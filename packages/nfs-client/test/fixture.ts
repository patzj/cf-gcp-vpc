import { once } from "node:events";
import net, { type Server, type Socket as NetSocket } from "node:net";
import { Readable, Writable } from "node:stream";

import type { NfsConnection, NfsTransport } from "../src/transport";
import { AUTH_SYS, RpcRecordDecoder } from "../src/rpc";
import { XdrReader, XdrWriter } from "../src/xdr";

const CONTENT = new TextEncoder().encode("hello from GCP Filestore\n");
const ROOT_HANDLE = Uint8Array.of(1);
// A 28-byte handle reproduces the length misread as an XDR boolean.
const REPORTS_HANDLE = new Uint8Array(28).fill(2);
const FILE_HANDLE = new Uint8Array(28).fill(3);

export interface FixtureOptions {
  badXid?: boolean;
  denyRpc?: boolean;
  delayMs?: number;
  noProgress?: boolean;
  finalType?: 1 | 2 | 5;
}

export interface NfsFixture {
  transport: NfsTransport;
  openSockets(): number;
  close(): Promise<void>;
}

export async function startFixture(
  options: FixtureOptions = {},
): Promise<NfsFixture> {
  const servers = new Map<number, Server>();
  const ports = new Map<number, number>();
  const sockets = new Set<NetSocket>();
  let corruptNextXid = options.badXid ?? false;
  let denyNextRpc = options.denyRpc ?? false;

  for (const logicalPort of [111, 2050, 2049]) {
    const server = net.createServer((socket) => {
      sockets.add(socket);
      socket.once("close", () => sockets.delete(socket));
      socket.on("error", (error: NodeJS.ErrnoException) => {
        // Cancellation can close the client while this server is replying.
        if (error.code !== "ECONNRESET" && error.code !== "EPIPE") throw error;
        socket.destroy();
      });
      const decoder = new RpcRecordDecoder(2 * 1024 * 1024);

      socket.on("data", (chunk) => {
        for (const record of decoder.push(chunk)) {
          const call = parseCall(record);
          const body = handleCall(logicalPort, call, options);
          const xid = corruptNextXid ? (call.xid + 1) >>> 0 : call.xid;
          corruptNextXid = false;
          const response = frameFragments(
            denyNextRpc ? deniedReply(xid) : acceptedReply(xid, body),
          );
          denyNextRpc = false;
          const send = () => {
            if (socket.destroyed) return;
            socket.write(response.slice(0, 2));
            socket.write(response.slice(2, 7));
            socket.write(response.slice(7));
          };
          if (options.delayMs) {
            setTimeout(send, options.delayMs);
          } else {
            send();
          }
        }
      });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Fixture server did not receive a TCP port");
    }
    servers.set(logicalPort, server);
    ports.set(logicalPort, address.port);
  }

  const transport: NfsTransport = {
    async connect(_host, logicalPort) {
      const port = ports.get(logicalPort);
      if (!port) {
        throw new Error(`Unexpected fixture port ${logicalPort}`);
      }
      return connectNodeSocket(port);
    },
  };

  return {
    transport,
    openSockets: () => sockets.size,
    async close() {
      for (const socket of sockets) {
        socket.destroy();
      }
      await Promise.all(
        [...servers.values()].map(
          (server) =>
            new Promise<void>((resolve, reject) => {
              server.close((error) => (error ? reject(error) : resolve()));
            }),
        ),
      );
    },
  };
}

async function connectNodeSocket(port: number): Promise<NfsConnection> {
  const socket = net.createConnection({ host: "127.0.0.1", port });
  await once(socket, "connect");

  return {
    readable: Readable.toWeb(socket) as unknown as ReadableStream<Uint8Array>,
    writable: Writable.toWeb(socket) as unknown as WritableStream<Uint8Array>,
    async close() {
      socket.destroy();
      await once(socket, "close").catch(() => undefined);
    },
  };
}

interface ParsedCall {
  xid: number;
  program: number;
  version: number;
  procedure: number;
  argumentsBody: Uint8Array;
}

function parseCall(record: Uint8Array): ParsedCall {
  const reader = new XdrReader(record);
  const xid = reader.uint32();
  reader.uint32();
  reader.uint32();
  const program = reader.uint32();
  const version = reader.uint32();
  const procedure = reader.uint32();
  reader.uint32();
  reader.opaque(400);
  reader.uint32();
  reader.opaque(400);
  return { xid, program, version, procedure, argumentsBody: reader.rest() };
}

function handleCall(
  logicalPort: number,
  call: ParsedCall,
  options: FixtureOptions,
): Uint8Array {
  if (logicalPort === 111) {
    if (call.program !== 100000 || call.version !== 2) {
      throw new Error("Unexpected portmapper call");
    }
    if (call.procedure === 0) {
      return new Uint8Array();
    }
    const argumentsReader = new XdrReader(call.argumentsBody);
    const requestedProgram = argumentsReader.uint32();
    argumentsReader.uint32();
    argumentsReader.uint32();
    argumentsReader.uint32();
    argumentsReader.done();
    return new XdrWriter()
      .uint32(requestedProgram === 100005 ? 2050 : 2049)
      .finish();
  }

  if (logicalPort === 2050) {
    const argumentsReader = new XdrReader(call.argumentsBody);
    if (argumentsReader.string(1024) !== "/share") {
      return new XdrWriter().uint32(13).finish();
    }
    argumentsReader.done();
    return new XdrWriter()
      .uint32(0)
      .opaque(ROOT_HANDLE)
      .uint32(1)
      .uint32(AUTH_SYS)
      .finish();
  }

  if (call.procedure === 1) {
    const reader = new XdrReader(call.argumentsBody);
    const handle = reader.opaque(64);
    reader.done();
    return new XdrWriter()
      .uint32(0)
      .bytes(attributes(typeForHandle(handle, options), sizeForHandle(handle)))
      .finish();
  }

  if (call.procedure === 3) {
    const reader = new XdrReader(call.argumentsBody);
    const parent = reader.opaque(64);
    const name = reader.string(255);
    reader.done();
    const child = lookupHandle(parent, name);
    if (!child) {
      return new XdrWriter().uint32(2).finish();
    }
    return new XdrWriter()
      .uint32(0)
      .opaque(child)
      .bool(true)
      .bytes(attributes(typeForHandle(child, options), sizeForHandle(child)))
      .bool(false)
      .finish();
  }

  if (call.procedure === 6) {
    const reader = new XdrReader(call.argumentsBody);
    const handle = reader.opaque(64);
    const offset = Number(reader.uint64());
    const count = reader.uint32();
    reader.done();
    if (!equal(handle, FILE_HANDLE)) {
      return new XdrWriter().uint32(21).finish();
    }
    if (options.noProgress) {
      return new XdrWriter()
        .uint32(0)
        .bool(true)
        .bytes(attributes(1, BigInt(CONTENT.length)))
        .uint32(0)
        .bool(false)
        .opaque(new Uint8Array())
        .finish();
    }

    const length = Math.min(7, count, CONTENT.length - offset);
    const data = CONTENT.slice(offset, offset + Math.max(0, length));
    return new XdrWriter()
      .uint32(0)
      .bool(true)
      .bytes(attributes(1, BigInt(CONTENT.length)))
      .uint32(data.length)
      .bool(offset + data.length >= CONTENT.length)
      .opaque(data)
      .finish();
  }

  throw new Error(`Unexpected procedure ${call.procedure}`);
}

function acceptedReply(xid: number, body: Uint8Array): Uint8Array {
  return new XdrWriter()
    .uint32(xid)
    .uint32(1)
    .uint32(0)
    .uint32(0)
    .opaque(new Uint8Array())
    .uint32(0)
    .bytes(body)
    .finish();
}

function deniedReply(xid: number): Uint8Array {
  return new XdrWriter()
    .uint32(xid)
    .uint32(1)
    .uint32(1)
    .uint32(0)
    .uint32(2)
    .uint32(2)
    .finish();
}

function frameFragments(record: Uint8Array): Uint8Array {
  const split = Math.max(1, Math.floor(record.length / 2));
  const first = record.slice(0, split);
  const second = record.slice(split);
  const framed = new Uint8Array(record.length + 8);
  const view = new DataView(framed.buffer);
  view.setUint32(0, first.length, false);
  framed.set(first, 4);
  view.setUint32(4 + first.length, 0x8000_0000 | second.length, false);
  framed.set(second, 8 + first.length);
  return framed;
}

function attributes(type: number, size: bigint): Uint8Array {
  return new XdrWriter()
    .uint32(type)
    .uint32(type === 2 ? 0o755 : 0o644)
    .uint32(1)
    .uint32(1000)
    .uint32(1000)
    .uint64(size)
    .uint64(size)
    .uint32(0)
    .uint32(0)
    .uint64(1n)
    .uint64(1n)
    .uint32(1)
    .uint32(0)
    .uint32(1)
    .uint32(0)
    .uint32(1)
    .uint32(0)
    .finish();
}

function lookupHandle(parent: Uint8Array, name: string): Uint8Array | undefined {
  if (equal(parent, ROOT_HANDLE) && name === "reports") {
    return REPORTS_HANDLE;
  }
  if (equal(parent, REPORTS_HANDLE) && name === "hello.txt") {
    return FILE_HANDLE;
  }
  return undefined;
}

function typeForHandle(handle: Uint8Array, options: FixtureOptions): number {
  if (equal(handle, ROOT_HANDLE) || equal(handle, REPORTS_HANDLE)) {
    return 2;
  }
  return options.finalType ?? 1;
}

function sizeForHandle(handle: Uint8Array): bigint {
  return equal(handle, FILE_HANDLE) ? BigInt(CONTENT.length) : 0n;
}

function equal(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((byte, i) => byte === right[i]);
}
