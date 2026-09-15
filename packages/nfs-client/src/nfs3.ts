import { NfsError, type NfsErrorStage } from "./errors";
import type { RpcConnection, RpcCredential } from "./rpc";
import { XdrReader, XdrWriter } from "./xdr";

export const NFS_PROGRAM = 100003;
export const NFS_VERSION = 3;
const NFSPROC3_GETATTR = 1;
const NFSPROC3_LOOKUP = 3;
const NFSPROC3_READ = 6;
const MAX_FILE_HANDLE_BYTES = 64;
const MAX_NAME_BYTES = 255;

const TYPE_NAMES: Record<number, NfsFileType> = {
  1: "regular",
  2: "directory",
  5: "symlink",
};

const STATUS_NAMES: Record<number, string> = {
  1: "PERM",
  2: "NOENT",
  5: "IO",
  13: "ACCES",
  20: "NOTDIR",
  21: "ISDIR",
  22: "INVAL",
  63: "NAMETOOLONG",
  70: "STALE",
};

export type NfsFileType = "regular" | "directory" | "symlink" | "other";

export interface NfsAttributes {
  type: NfsFileType;
  mode: number;
  uid: number;
  gid: number;
  size: bigint;
  modifiedAt: {
    seconds: number;
    nanoseconds: number;
  };
}

export interface NfsLookupResult {
  handle: Uint8Array;
  attributes?: NfsAttributes;
}

export interface NfsReadResult {
  data: Uint8Array;
  eof: boolean;
}

export async function getAttributes(
  rpc: RpcConnection,
  credential: RpcCredential,
  handle: Uint8Array,
  signal?: AbortSignal,
): Promise<NfsAttributes> {
  const result = await rpc.call(
    NFS_PROGRAM,
    NFS_VERSION,
    NFSPROC3_GETATTR,
    encodeHandle(handle),
    credential,
    signal,
  );
  const reader = new XdrReader(result);
  assertNfsOk(reader, "getattr");
  const attributes = readAttributes(reader);
  reader.done();
  return attributes;
}

export async function lookup(
  rpc: RpcConnection,
  credential: RpcCredential,
  directoryHandle: Uint8Array,
  name: string,
  signal?: AbortSignal,
): Promise<NfsLookupResult> {
  if (new TextEncoder().encode(name).length > MAX_NAME_BYTES) {
    throw new NfsError("path", `NFS path component is too long: ${name}`);
  }

  const argumentsBody = new XdrWriter()
    .opaque(directoryHandle)
    .string(name)
    .finish();
  const result = await rpc.call(
    NFS_PROGRAM,
    NFS_VERSION,
    NFSPROC3_LOOKUP,
    argumentsBody,
    credential,
    signal,
  );
  const reader = new XdrReader(result);
  assertNfsOk(reader, "lookup");

  // RFC 1813 section 3.3.3: LOOKUP returns nfs_fh3 directly, without a boolean.
  const handle = reader.opaque(MAX_FILE_HANDLE_BYTES);
  const attributes = readOptionalAttributes(reader);
  readOptionalAttributes(reader);
  reader.done();
  return { handle, attributes };
}

export async function read(
  rpc: RpcConnection,
  credential: RpcCredential,
  handle: Uint8Array,
  offset: bigint,
  count: number,
  signal?: AbortSignal,
): Promise<NfsReadResult> {
  const argumentsBody = new XdrWriter()
    .opaque(handle)
    .uint64(offset)
    .uint32(count)
    .finish();
  const result = await rpc.call(
    NFS_PROGRAM,
    NFS_VERSION,
    NFSPROC3_READ,
    argumentsBody,
    credential,
    signal,
  );
  const reader = new XdrReader(result);
  assertNfsOk(reader, "read");
  readOptionalAttributes(reader);
  const returnedCount = reader.uint32();
  const eof = reader.bool();
  const data = reader.opaque(count);
  reader.done();

  if (returnedCount !== data.length) {
    throw new NfsError(
      "protocol",
      `READ count ${returnedCount} does not match ${data.length} data bytes`,
    );
  }
  return { data, eof };
}

function encodeHandle(handle: Uint8Array): Uint8Array {
  if (handle.length > MAX_FILE_HANDLE_BYTES) {
    throw new NfsError("protocol", "NFS file handle is too long");
  }
  return new XdrWriter().opaque(handle).finish();
}

function assertNfsOk(reader: XdrReader, stage: NfsErrorStage): void {
  const status = reader.uint32();
  if (status !== 0) {
    const name = STATUS_NAMES[status] ?? `STATUS_${status}`;
    throw new NfsError(stage, `NFS ${name} (${status})`, { status });
  }
}

function readOptionalAttributes(reader: XdrReader): NfsAttributes | undefined {
  return reader.bool() ? readAttributes(reader) : undefined;
}

function readAttributes(reader: XdrReader): NfsAttributes {
  const rawType = reader.uint32();
  const mode = reader.uint32();
  reader.uint32();
  const uid = reader.uint32();
  const gid = reader.uint32();
  const size = reader.uint64();
  reader.uint64();
  reader.uint32();
  reader.uint32();
  reader.uint64();
  reader.uint64();
  reader.uint32();
  reader.uint32();
  const modifiedSeconds = reader.uint32();
  const modifiedNanoseconds = reader.uint32();
  reader.uint32();
  reader.uint32();

  return {
    type: TYPE_NAMES[rawType] ?? "other",
    mode,
    uid,
    gid,
    size,
    modifiedAt: {
      seconds: modifiedSeconds,
      nanoseconds: modifiedNanoseconds,
    },
  };
}
