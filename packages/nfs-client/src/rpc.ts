import { NfsError, toNfsError, waitFor } from "./errors";
import type { NfsConnection } from "./transport";
import { XdrReader, XdrWriter } from "./xdr";

const RPC_CALL = 0;
const RPC_REPLY = 1;
const RPC_VERSION = 2;
const REPLY_ACCEPTED = 0;
const ACCEPT_SUCCESS = 0;
const LAST_FRAGMENT = 0x8000_0000;
const MAX_AUTH_BYTES = 400;

export const AUTH_NONE = 0;
export const AUTH_SYS = 1;

export interface RpcCredential {
  flavor: number;
  body: Uint8Array;
}

export const NO_CREDENTIAL: RpcCredential = {
  flavor: AUTH_NONE,
  body: new Uint8Array(),
};

export function authSysCredential(uid: number, gid: number): RpcCredential {
  const body = new XdrWriter()
    .uint32(Math.floor(Date.now() / 1000) >>> 0)
    .string("cloudflare-worker")
    .uint32(uid)
    .uint32(gid)
    .uint32(0)
    .finish();

  return { flavor: AUTH_SYS, body };
}

export class RpcRecordDecoder {
  private pending: Uint8Array<ArrayBufferLike> = new Uint8Array();
  private readonly fragments: Uint8Array[] = [];
  private recordLength = 0;

  constructor(private readonly maxRecordBytes: number) {}

  push(chunk: Uint8Array): Uint8Array[] {
    this.pending = concatenate([this.pending, chunk]);
    const records: Uint8Array[] = [];

    while (this.pending.length >= 4) {
      const marker = new DataView(
        this.pending.buffer,
        this.pending.byteOffset,
        4,
      ).getUint32(0, false);
      const fragmentLength = marker & 0x7fff_ffff;

      if (fragmentLength > this.maxRecordBytes) {
        throw new NfsError("rpc", "RPC fragment exceeds configured limit");
      }
      if (this.recordLength + fragmentLength > this.maxRecordBytes) {
        throw new NfsError("rpc", "RPC record exceeds configured limit");
      }
      if (this.pending.length < 4 + fragmentLength) {
        break;
      }

      const fragment = this.pending.slice(4, 4 + fragmentLength);
      this.pending = this.pending.slice(4 + fragmentLength);
      this.fragments.push(fragment);
      this.recordLength += fragmentLength;

      if ((marker & LAST_FRAGMENT) !== 0) {
        records.push(concatenate(this.fragments));
        this.fragments.length = 0;
        this.recordLength = 0;
      }
    }

    return records;
  }
}

export class RpcConnection {
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  private readonly writer: WritableStreamDefaultWriter<Uint8Array>;
  private readonly decoder: RpcRecordDecoder;
  private readonly records: Uint8Array[] = [];
  private nextXid = randomXid();
  private active = false;
  private closed = false;

  constructor(
    private readonly connection: NfsConnection,
    private readonly timeoutMs: number,
    maxRecordBytes: number,
  ) {
    this.reader = connection.readable.getReader();
    this.writer = connection.writable.getWriter();
    this.decoder = new RpcRecordDecoder(maxRecordBytes);
  }

  async call(
    program: number,
    version: number,
    procedure: number,
    argumentsBody: Uint8Array,
    credential: RpcCredential,
    signal?: AbortSignal,
  ): Promise<Uint8Array> {
    if (this.closed) {
      throw new NfsError("rpc", "RPC connection is closed");
    }
    if (this.active) {
      throw new NfsError("rpc", "Concurrent RPC calls are not supported");
    }

    this.active = true;
    const xid = this.allocateXid();

    try {
      const request = encodeCall(
        xid,
        program,
        version,
        procedure,
        credential,
        argumentsBody,
      );
      await waitFor(
        this.writer.write(frameRecord(request)),
        this.timeoutMs,
        signal,
        () => void this.close(),
      );
      const reply = await this.nextRecord(signal);
      return decodeReply(reply, xid);
    } catch (error) {
      throw toNfsError(error, "rpc", "RPC call failed");
    } finally {
      this.active = false;
    }
  }

  async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;

    try {
      await this.connection.close();
    } catch {
      // Closing is best effort after a protocol or transport failure.
    }

    try {
      this.reader.releaseLock();
      this.writer.releaseLock();
    } catch {
      // A pending read or write releases after the underlying socket closes.
    }
  }

  private allocateXid(): number {
    const xid = this.nextXid;
    this.nextXid = (this.nextXid + 1) >>> 0;
    return xid;
  }

  private async nextRecord(signal?: AbortSignal): Promise<Uint8Array> {
    while (this.records.length === 0) {
      const result = await waitFor(
        this.reader.read(),
        this.timeoutMs,
        signal,
        () => void this.close(),
      );
      if (result.done) {
        throw new NfsError("transport", "TCP connection closed before RPC reply");
      }
      this.records.push(...this.decoder.push(result.value));
    }

    return this.records.shift()!;
  }
}

function encodeCall(
  xid: number,
  program: number,
  version: number,
  procedure: number,
  credential: RpcCredential,
  body: Uint8Array,
): Uint8Array {
  return new XdrWriter()
    .uint32(xid)
    .uint32(RPC_CALL)
    .uint32(RPC_VERSION)
    .uint32(program)
    .uint32(version)
    .uint32(procedure)
    .uint32(credential.flavor)
    .opaque(credential.body)
    .uint32(AUTH_NONE)
    .opaque(new Uint8Array())
    .bytes(body)
    .finish();
}

function decodeReply(record: Uint8Array, expectedXid: number): Uint8Array {
  const reader = new XdrReader(record);
  const xid = reader.uint32();
  if (xid !== expectedXid) {
    throw new NfsError(
      "rpc",
      `Unexpected RPC XID ${xid}; expected ${expectedXid}`,
    );
  }
  if (reader.uint32() !== RPC_REPLY) {
    throw new NfsError("rpc", "RPC response is not a reply");
  }
  if (reader.uint32() !== REPLY_ACCEPTED) {
    throw new NfsError("rpc", "RPC request was denied by the server");
  }

  reader.uint32();
  reader.opaque(MAX_AUTH_BYTES);
  const status = reader.uint32();
  if (status !== ACCEPT_SUCCESS) {
    throw new NfsError("rpc", `RPC server rejected procedure with status ${status}`);
  }
  return reader.rest();
}

function frameRecord(record: Uint8Array): Uint8Array {
  if (record.length > 0x7fff_ffff) {
    throw new NfsError("rpc", "RPC request is too large");
  }
  const result = new Uint8Array(record.length + 4);
  new DataView(result.buffer).setUint32(0, LAST_FRAGMENT | record.length, false);
  result.set(record, 4);
  return result;
}

function randomXid(): number {
  const value = new Uint32Array(1);
  crypto.getRandomValues(value);
  return value[0];
}

function concatenate(parts: readonly Uint8Array[]): Uint8Array {
  const length = parts.reduce((sum, part) => sum + part.length, 0);
  const result = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}
