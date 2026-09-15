import assert from "node:assert/strict";
import test from "node:test";

import { RpcRecordDecoder } from "../src/rpc";

test("RPC decoder reassembles fragments split across stream chunks", () => {
  const decoder = new RpcRecordDecoder(64);
  const bytes = Uint8Array.of(
    0,
    0,
    0,
    2,
    1,
    2,
    0x80,
    0,
    0,
    3,
    3,
    4,
    5,
  );

  assert.deepEqual(decoder.push(bytes.slice(0, 3)), []);
  assert.deepEqual(decoder.push(bytes.slice(3, 8)), []);
  assert.deepEqual(decoder.push(bytes.slice(8)), [Uint8Array.of(1, 2, 3, 4, 5)]);
});

test("RPC decoder returns coalesced records", () => {
  const decoder = new RpcRecordDecoder(64);
  const bytes = Uint8Array.of(
    0x80,
    0,
    0,
    1,
    7,
    0x80,
    0,
    0,
    2,
    8,
    9,
  );
  assert.deepEqual(decoder.push(bytes), [Uint8Array.of(7), Uint8Array.of(8, 9)]);
});

test("RPC decoder rejects oversized fragments", () => {
  const decoder = new RpcRecordDecoder(4);
  assert.throws(
    () => decoder.push(Uint8Array.of(0x80, 0, 0, 5)),
    /fragment exceeds configured limit/,
  );
});
