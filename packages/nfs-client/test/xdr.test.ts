import assert from "node:assert/strict";
import test from "node:test";

import { NfsError } from "../src/errors";
import { XdrReader, XdrWriter } from "../src/xdr";

test("XDR round-trips aligned values and uint64", () => {
  const encoded = new XdrWriter()
    .uint32(42)
    .uint64(0x0102_0304_0506_0708n)
    .opaque(Uint8Array.of(1, 2, 3, 4, 5))
    .string("hello")
    .finish();
  const reader = new XdrReader(encoded);

  assert.equal(reader.uint32(), 42);
  assert.equal(reader.uint64(), 0x0102_0304_0506_0708n);
  assert.deepEqual(reader.opaque(5), Uint8Array.of(1, 2, 3, 4, 5));
  assert.equal(reader.string(5), "hello");
  reader.done();
});

test("XDR rejects truncated and oversized opaque values", () => {
  assert.throws(
    () => new XdrReader(Uint8Array.of(0, 0, 0)).uint32(),
    NfsError,
  );

  const oversized = new XdrWriter().uint32(10).finish();
  assert.throws(() => new XdrReader(oversized).opaque(4), /exceeds 4 bytes/);
});

test("XDR validates booleans and trailing bytes", () => {
  assert.throws(
    () => new XdrReader(new XdrWriter().uint32(2).finish()).bool(),
    /Invalid XDR boolean/,
  );
  assert.throws(
    () => new XdrReader(Uint8Array.of(1)).done(),
    /trailing XDR bytes/,
  );
});
