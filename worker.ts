import { authSys, connectNfs3 } from "enefes";
import postgres from "postgres";

interface Env {
  PRIVATE_NETWORK: {
    connect(address: string): Socket | Promise<Socket>;
  };
  FILESTORE_IP: string;
  NFS_EXPORT_PATH: string;
  /** JSON array of the seeded paths, e.g. ["/reports/2026/q4/summary.txt"]. */
  NFS_SEED_FILES: string;
  HYPERDRIVE: Hyperdrive;
  REDIS_HOST: string;
}

function connectNfs(env: Env) {
  return connectNfs3({
    host: env.FILESTORE_IP,
    connect: (address) => env.PRIVATE_NETWORK.connect(address),
    path: env.NFS_EXPORT_PATH,
    credential: authSys({ uid: 1000, gid: 1000 }),
  });
}

/** Mounts the export and reads its root attributes. */
async function checkNfs(env: Env): Promise<void> {
  const nfs = await connectNfs(env);
  try {
    await nfs.getattr(nfs.root);
  } finally {
    await nfs.close();
  }
}

async function checkCloudSql(env: Env): Promise<void> {
  const sql = postgres(env.HYPERDRIVE.connectionString, {
    max: 1,
    fetch_types: false,
  });
  try {
    await sql`SELECT 1`;
  } finally {
    await sql.end();
  }
}

async function checkRedis(env: Env): Promise<void> {
  const socket = await env.PRIVATE_NETWORK.connect(`${env.REDIS_HOST}:6379`);
  const writer = socket.writable.getWriter();
  const reader = socket.readable.getReader();

  try {
    await writer.write(new TextEncoder().encode("PING\r\n"));

    const result = await reader.read();
    const reply = new TextDecoder().decode(result.value ?? new Uint8Array());

    if (!reply.startsWith("+PONG")) {
      throw new Error("Redis did not return PONG");
    }
  } finally {
    reader.releaseLock();
    writer.releaseLock();
    socket.close();
  }
}

/** Every check reported by /health, keyed by its name in the response. */
const CHECKS: Record<string, (env: Env) => Promise<void>> = {
  nfs: checkNfs,
  cloudSql: checkCloudSql,
  redis: checkRedis,
};

async function health(env: Env): Promise<Response> {
  const checks = Object.entries(CHECKS);
  const results = await Promise.allSettled(checks.map(([, check]) => check(env)));
  const report: Record<string, string> = {};
  checks.forEach(([name], i) => {
    const result = results[i];
    report[name] = result.status === "fulfilled" ? "ok" : "failed";
    if (result.status === "rejected") console.error(`${name} check failed:`, result.reason);
  });
  const healthy = results.every((result) => result.status === "fulfilled");
  return Response.json({ status: healthy ? "ok" : "error", ...report }, { status: healthy ? 200 : 503 });
}

/** Streams a seeded file. */
async function readFile(env: Env, path: string): Promise<Response> {
  try {
    const nfs = await connectNfs(env);
    const { handle, attributes } = await nfs.lookupPath(path);
    return new Response(nfs.readStream(handle), {
      headers: { "content-length": String(attributes.size) },
    });
  } catch (error) {
    return Response.json({ error: String(error) }, { status: 502 });
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);

    if (pathname === "/health") {
      return health(env);
    }

    // Only seeded files are served.
    const path = pathname.slice("/files".length);
    if (pathname.startsWith("/files/") && JSON.parse(env.NFS_SEED_FILES).includes(path)) {
      return readFile(env, path);
    }

    return Response.json({ error: "not found" }, { status: 404 });
  },
};
