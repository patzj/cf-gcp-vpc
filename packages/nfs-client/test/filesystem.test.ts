import assert from "node:assert/strict";
import test from "node:test";

import { NfsFileSystem, type NfsFileSystemOptions, type NfsOperation } from "@cf-gcp-vpc/nfs-client";
import { startFixture, type NfsFixture } from "./fixture";

const PATH = "/reports/hello.txt";
const CONTENT = "hello from GCP Filestore\n";
const EXPECTED = {
  bytes: 25,
  sha256: "f9c63ae1bc003b0fd601e6e22ec2f71ff904287bdea2de3bcfe298a9e3c00dfc",
};

test("filesystem reads concurrently without caller-managed connections", async (t) => {
  const fixture = await startFixture();
  t.after(() => fixture.close());
  const events: NfsOperation[] = [];
  const fs = createFileSystem(fixture, { onOperation: (event) => events.push(event) });

  const results = await Promise.all([fs.readFile(PATH), fs.readFile(PATH)]);
  for (const result of results) assert.equal(new TextDecoder().decode(result), CONTENT);
  assert.equal(events.length, 2);
  for (const event of events) {
    assert.equal(event.operation, "readFile");
    assert.equal(event.bytes, 25);
    assert.equal(event.errorStage, undefined);
    assert.match(event.pathHash, /^[a-f0-9]{64}$/);
    assert.ok(event.latencyMs >= 0);
    assert.equal("path" in event, false);
  }
  await assertClosed(fixture);
});

test("filesystem verifies size and digest and reports verification failures", async (t) => {
  const fixture = await startFixture();
  t.after(() => fixture.close());
  const events: NfsOperation[] = [];
  const fs = createFileSystem(fixture, { onOperation: (event) => events.push(event) });

  assert.deepEqual(await fs.verifyFile(PATH, EXPECTED), EXPECTED);
  await assert.rejects(fs.verifyFile(PATH, { ...EXPECTED, bytes: 24 }), /did not match/);
  await assert.rejects(fs.verifyFile(PATH, { ...EXPECTED, sha256: "0".repeat(64) }), /did not match/);
  assert.deepEqual(events.map(({ operation, errorStage }) => [operation, errorStage]), [
    ["verifyFile", undefined], ["verifyFile", "read"], ["verifyFile", "read"],
  ]);
  await assertClosed(fixture);
});

test("filesystem streams directly into a Response and reports completion once", async (t) => {
  const fixture = await startFixture();
  t.after(() => fixture.close());
  const events: NfsOperation[] = [];
  const fs = createFileSystem(fixture, { onOperation: (event) => events.push(event) });

  assert.equal(await new Response(await fs.readStream(PATH)).text(), CONTENT);
  assert.equal(events.length, 1);
  assert.equal(events[0].operation, "readStream");
  assert.equal(events[0].bytes, 25);
  assert.equal(events[0].errorStage, undefined);
  await assertClosed(fixture);
});

test("cancelling a file stream closes its connection and reports cancellation once", async (t) => {
  const fixture = await startFixture();
  t.after(() => fixture.close());
  const events: NfsOperation[] = [];
  const fs = createFileSystem(fixture, { onOperation: (event) => events.push(event) });
  const reader = (await fs.readStream(PATH)).getReader();

  const first = await reader.read();
  assert.equal(first.value?.length, 7);
  await reader.cancel();
  reader.releaseLock();
  assert.equal(events.length, 1);
  assert.equal(events[0].bytes, 7);
  assert.equal(events[0].errorStage, "cancelled");
  await assertClosed(fixture);
});

test("filesystem closes connections on setup and stream failures", async (t) => {
  for (const scenario of [
    { fixture: {}, path: "/missing.txt", maxReadBytes: 1024, stage: "lookup" },
    { fixture: {}, path: PATH, maxReadBytes: 10, stage: "read" },
    { fixture: { noProgress: true }, path: PATH, maxReadBytes: 1024, stage: "read" },
  ]) {
    const fixture = await startFixture(scenario.fixture);
    t.after(() => fixture.close());
    const events: NfsOperation[] = [];
    const fs = createFileSystem(fixture, {
      maxReadBytes: scenario.maxReadBytes,
      onOperation: (event) => events.push(event),
    });
    await assert.rejects(async () => new Response(await fs.readStream(scenario.path)).text());
    assert.equal(events.length, 1);
    assert.equal(events[0].errorStage, scenario.stage);
    await assertClosed(fixture);
  }
});

test("filesystem honors caller cancellation during streaming", async (t) => {
  const fixture = await startFixture();
  t.after(() => fixture.close());
  const events: NfsOperation[] = [];
  const fs = createFileSystem(fixture, { onOperation: (event) => events.push(event) });
  const controller = new AbortController();
  const stream = await fs.readStream(PATH, controller.signal);

  controller.abort();
  await assert.rejects(new Response(stream).text(), { stage: "cancelled" });
  assert.equal(events.length, 1);
  assert.equal(events[0].errorStage, "cancelled");
  await assertClosed(fixture);
});

test("filesystem imposes a deadline across the whole operation", async (t) => {
  const fixture = await startFixture({ delayMs: 20 });
  t.after(() => fixture.close());
  const fs = createFileSystem(fixture, { timeoutMs: 150 });

  await assert.rejects(fs.readFile(PATH), { stage: "timeout" });
  await assertClosed(fixture);
});

function createFileSystem(fixture: NfsFixture, overrides: Partial<NfsFileSystemOptions> = {}) {
  return new NfsFileSystem({
    transport: fixture.transport,
    server: "filestore.test",
    exportPath: "/share",
    uid: 1000,
    gid: 1000,
    ...overrides,
  });
}

async function assertClosed(fixture: NfsFixture) {
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(fixture.openSockets(), 0);
}
