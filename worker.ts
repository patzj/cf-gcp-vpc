import { NfsFileSystem, toNfsError, type NfsError } from "@cf-gcp-vpc/nfs-client";
import {
  WorkersVpcTransport,
  type PrivateNetworkBinding,
} from "@cf-gcp-vpc/nfs-client/workers";

const FILE_PATH = "/reports/hello.txt";
const FILE_BYTES = 25;
const JSON_HEADERS = {
  "content-type": "application/json",
  "cache-control": "no-store",
};

interface Env {
  PRIVATE_NETWORK: PrivateNetworkBinding;
  FILESTORE_IP: string;
  NFS_EXPORT_PATH: string;
  NFS_EXPECTED_SHA256: string;
}

function createNfs(env: Env, request?: Request): NfsFileSystem {
  const requestId = request?.headers.get("cf-ray") ?? crypto.randomUUID();
  return new NfsFileSystem({
    transport: new WorkersVpcTransport(env.PRIVATE_NETWORK),
    server: env.FILESTORE_IP,
    exportPath: env.NFS_EXPORT_PATH,
    uid: 1000,
    gid: 1000,
    maxReadBytes: 1024 * 1024,
    timeoutMs: 10_000,
    onOperation: (event) => console.log(JSON.stringify({
      ...event,
      requestId,
      operation: event.operation === "verifyFile" ? "health" : "readFile",
    })),
  });
}

async function checkNfs(env: Env, request?: Request): Promise<void> {
  const nfs = createNfs(env, request);
  await nfs.verifyFile(FILE_PATH, {
    bytes: FILE_BYTES,
    sha256: env.NFS_EXPECTED_SHA256,
  }, request?.signal);
}

function json(body: object, status: number): Response {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (request.method !== "GET") {
      return json({ error: "not found" }, 404);
    }

    if (path === `/files${FILE_PATH}`) {
      try {
        const nfs = createNfs(env, request);
        return new Response(await nfs.readStream(FILE_PATH, request.signal), {
          headers: {
            "content-type": "text/plain; charset=utf-8",
            "cache-control": "no-store",
          },
        });
      } catch (error) {
        const { stage, message } = toNfsError(error);
        return json({ stage, error: message }, stage === "timeout" ? 504 : 502);
      }
    }

    if (path !== "/health") {
      return json({ error: "not found" }, 404);
    }

    let nfsOk = false;
    let nfsError: NfsError | undefined;

    try {
      await checkNfs(env, request);
      nfsOk = true;
    } catch (error) {
      nfsOk = false;
      nfsError = toNfsError(error);
    }

    const healthy = nfsOk;

    return json(
      {
        status: healthy ? "ok" : "error",
        nfs: nfsOk ? "ok" : "failed",
        ...(nfsError
          ? { stage: nfsError.stage, error: nfsError.message }
          : { path: FILE_PATH, bytes: FILE_BYTES, sha256: env.NFS_EXPECTED_SHA256 }),
      },
      healthy ? 200 : 503,
    );
  },
};

/* Previous Cloud SQL and Memorystore health check, preserved while those
resources are disabled.

import postgres from "postgres";

interface Env {
  HYPERDRIVE: Hyperdrive;
  PRIVATE_NETWORK: {
    connect(address: string): Promise<Socket>;
  };
  REDIS_HOST: string;
}

async function checkCloudSql(env: Env): Promise<void> {
  const sql = postgres(env.HYPERDRIVE.connectionString, {
    max: 1,
    fetch_types: false,
  });
  await sql`SELECT 1`;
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

let cloudSqlOk = false;
let redisOk = false;

try {
  await checkCloudSql(env);
  cloudSqlOk = true;
} catch {
  cloudSqlOk = false;
}

try {
  await checkRedis(env);
  redisOk = true;
} catch {
  redisOk = false;
}

const healthy = cloudSqlOk && redisOk;

return json(
  {
    status: healthy ? "ok" : "error",
    cloudSql: cloudSqlOk ? "ok" : "failed",
    redis: redisOk ? "ok" : "failed",
  },
  healthy ? 200 : 503,
);
*/
