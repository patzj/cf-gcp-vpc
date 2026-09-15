import assert from "node:assert/strict";
import test from "node:test";
import { NfsError } from "@cf-gcp-vpc/nfs-client";

import worker from "../worker";
import { startFixture } from "../packages/nfs-client/test/fixture";

const SHA256 = "f9c63ae1bc003b0fd601e6e22ec2f71ff904287bdea2de3bcfe298a9e3c00dfc";

test("Worker uses the library through the VPC adapter for health and file routes", async (t) => {
  const fixture = await startFixture();
  t.after(() => fixture.close());
  const logs = t.mock.method(console, "log", () => {});
  const addresses: { hostname: string; port: number }[] = [];
  const env = {
    PRIVATE_NETWORK: {
      connect(address: { hostname: string; port: number }) {
        addresses.push(address);
        return fixture.transport.connect(address.hostname, address.port);
      },
    },
    FILESTORE_IP: "filestore.test",
    NFS_EXPORT_PATH: "/share",
    NFS_EXPECTED_SHA256: SHA256,
  };
  const request = (path: string) => new Request(`https://worker.test${path}`, {
    headers: { "cf-ray": "test-ray" },
  });

  const health = await worker.fetch(request("/health"), env);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), {
    status: "ok", nfs: "ok", path: "/reports/hello.txt", bytes: 25, sha256: SHA256,
  });

  const file = await worker.fetch(request("/files/reports/hello.txt"), env);
  assert.equal(file.status, 200);
  assert.equal(file.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(file.headers.get("cache-control"), "no-store");
  assert.equal(await file.text(), "hello from GCP Filestore\n");
  assert.deepEqual(addresses.map(({ port }) => port), [111, 2050, 2049, 111, 2050, 2049]);
  assert.ok(addresses.every(({ hostname }) => hostname === env.FILESTORE_IP));
  assert.equal(logs.mock.callCount(), 2);
  const events = logs.mock.calls.map((call) => JSON.parse(call.arguments[0] as string));
  assert.deepEqual(events.map(({ operation, bytes, requestId }) => [operation, bytes, requestId]), [
    ["health", 25, "test-ray"], ["readFile", 25, "test-ray"],
  ]);

  const failed = await worker.fetch(request("/health"), { ...env, NFS_EXPECTED_SHA256: "wrong" });
  assert.equal(failed.status, 503);
  assert.deepEqual(await failed.json(), {
    status: "error", nfs: "failed", stage: "read", error: "File size or SHA-256 did not match",
  });
  assert.equal(logs.mock.callCount(), 3);
  assert.equal(JSON.parse(logs.mock.calls[2].arguments[0] as string).errorStage, "read");

  const before = addresses.length;
  assert.equal((await worker.fetch(request("/files/other.txt"), env)).status, 404);
  assert.equal((await worker.fetch(new Request("https://worker.test/health", { method: "POST" }), env)).status, 404);
  assert.equal(addresses.length, before);
});

test("Worker maps library failures to health, gateway, and timeout responses", async (t) => {
  t.mock.method(console, "log", () => {});
  for (const scenario of [
    { path: "/health", error: new Error("connection failed"), status: 503, stage: "transport" },
    { path: "/files/reports/hello.txt", error: new Error("connection failed"), status: 502, stage: "transport" },
    { path: "/files/reports/hello.txt", error: new NfsError("timeout", "deadline reached"), status: 504, stage: "timeout" },
  ]) {
    const response = await worker.fetch(new Request(`https://worker.test${scenario.path}`), {
      PRIVATE_NETWORK: { connect() { throw scenario.error; } },
      FILESTORE_IP: "filestore.test",
      NFS_EXPORT_PATH: "/share",
      NFS_EXPECTED_SHA256: SHA256,
    });
    assert.equal(response.status, scenario.status);
    assert.equal((await response.json() as { stage: string }).stage, scenario.stage);
  }
});
