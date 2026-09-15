import assert from "node:assert/strict";
import test from "node:test";

import { NfsClient } from "../src/client";
import { NfsError } from "../src/errors";
import { startFixture } from "./fixture";

test("client stats and streams a nested file over TCP with 28-byte LOOKUP handles", async (t) => {
  const fixture = await startFixture();
  t.after(() => fixture.close());
  const client = createClient(fixture.transport);

  await client.connect();
  const attributes = await client.stat("/reports/hello.txt");
  assert.equal(attributes.type, "regular");
  assert.equal(attributes.size, 25n);

  const data = await collect(await client.readFile("/reports/hello.txt"));
  assert.equal(new TextDecoder().decode(data), "hello from GCP Filestore\n");
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(fixture.openSockets(), 0);
});

test("client rejects unsafe paths before lookup", async (t) => {
  const fixture = await startFixture();
  t.after(() => fixture.close());
  const client = createClient(fixture.transport);
  await client.connect();

  for (const path of [
    "reports/hello.txt",
    "/reports//hello.txt",
    "/reports/../hello.txt",
    "/reports/",
    `/reports/${"a".repeat(256)}`,
    "/reports/hello\0.txt",
  ]) {
    await assert.rejects(client.stat(path), (error: unknown) => {
      return error instanceof NfsError && error.stage === "path";
    });
  }
  await client.close();
});

test("client maps missing paths to lookup errors", async (t) => {
  const fixture = await startFixture();
  t.after(() => fixture.close());
  const client = createClient(fixture.transport);
  await client.connect();

  await assert.rejects(client.stat("/reports/missing.txt"), (error: unknown) => {
    return (
      error instanceof NfsError &&
      error.stage === "lookup" &&
      error.status === 2
    );
  });
  await client.close();
});

test("client rejects symlinks and non-files", async (t) => {
  const symlinkFixture = await startFixture({ finalType: 5 });
  t.after(() => symlinkFixture.close());
  const symlinkClient = createClient(symlinkFixture.transport);
  await symlinkClient.connect();
  await assert.rejects(
    symlinkClient.readFile("/reports/hello.txt"),
    /Symbolic links are not supported/,
  );
  await symlinkClient.close();

  const directoryFixture = await startFixture({ finalType: 2 });
  t.after(() => directoryFixture.close());
  const directoryClient = createClient(directoryFixture.transport);
  await directoryClient.connect();
  await assert.rejects(
    directoryClient.readFile("/reports/hello.txt"),
    /not a regular file/,
  );
  await directoryClient.close();
});

test("client enforces maximum file size and forward progress", async (t) => {
  const sizeFixture = await startFixture();
  t.after(() => sizeFixture.close());
  const sizeClient = createClient(sizeFixture.transport, { maxReadBytes: 10 });
  await sizeClient.connect();
  await assert.rejects(
    sizeClient.readFile("/reports/hello.txt"),
    /exceeds the 10-byte limit/,
  );
  await sizeClient.close();

  const progressFixture = await startFixture({ noProgress: true });
  t.after(() => progressFixture.close());
  const progressClient = createClient(progressFixture.transport);
  await progressClient.connect();
  await assert.rejects(
    collect(await progressClient.readFile("/reports/hello.txt")),
    /made no progress/,
  );
});

test("client rejects mismatched XIDs", async (t) => {
  const fixture = await startFixture({ badXid: true });
  t.after(() => fixture.close());
  const client = createClient(fixture.transport);

  await assert.rejects(client.connect(), /Unexpected RPC XID/);
});

test("client reports RPC-level rejection separately", async (t) => {
  const fixture = await startFixture({ denyRpc: true });
  t.after(() => fixture.close());
  const client = createClient(fixture.transport);

  await assert.rejects(client.connect(), (error: unknown) => {
    return error instanceof NfsError && error.stage === "rpc";
  });
});

test("client times out and honors cancellation", async (t) => {
  const fixture = await startFixture({ delayMs: 50 });
  t.after(() => fixture.close());
  const client = createClient(fixture.transport, { timeoutMs: 10 });
  await assert.rejects(client.connect(), (error: unknown) => {
    return error instanceof NfsError && error.stage === "timeout";
  });

  const cancelled = createClient(fixture.transport);
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 5);
  await assert.rejects(cancelled.connect(controller.signal), (error: unknown) => {
    return error instanceof NfsError && error.stage === "cancelled";
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(fixture.openSockets(), 0);
});

function createClient(
  transport: import("../src/transport").NfsTransport,
  overrides: { maxReadBytes?: number; timeoutMs?: number } = {},
): NfsClient {
  return new NfsClient({
    transport,
    server: "filestore.test",
    exportPath: "/share",
    uid: 1000,
    gid: 1000,
    maxReadBytes: overrides.maxReadBytes,
    timeoutMs: overrides.timeoutMs,
  });
}

async function collect(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of stream) {
    chunks.push(chunk);
  }
  const result = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}
