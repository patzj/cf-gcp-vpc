import postgres from "postgres";

const JSON_HEADERS = {
  "content-type": "application/json",
  "cache-control": "no-store",
};

interface Env {
  HYPERDRIVE: Hyperdrive;
  PRIVATE_NETWORK: {
    connect(address: string): Promise<Socket>;
  };
  REDIS_HOST: string;
}

function json(body: object, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: JSON_HEADERS,
  });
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

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method !== "GET" || url.pathname !== "/health") {
      return json({ error: "not found" }, 404);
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
  },
};
