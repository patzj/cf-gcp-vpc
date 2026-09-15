import { NfsError } from "./errors";
import { AUTH_SYS, type RpcConnection, type RpcCredential } from "./rpc";
import { XdrReader, XdrWriter } from "./xdr";

export const MOUNT_PROGRAM = 100005;
export const MOUNT_VERSION = 3;
const MOUNT_MNT = 1;
const MAX_EXPORT_PATH_BYTES = 1024;
const MAX_FILE_HANDLE_BYTES = 64;
const MAX_AUTH_FLAVORS = 32;

export async function mountExport(
  rpc: RpcConnection,
  exportPath: string,
  credential: RpcCredential,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  if (new TextEncoder().encode(exportPath).length > MAX_EXPORT_PATH_BYTES) {
    throw new NfsError("mount", "NFS export path is too long");
  }

  const result = await rpc.call(
    MOUNT_PROGRAM,
    MOUNT_VERSION,
    MOUNT_MNT,
    new XdrWriter().string(exportPath).finish(),
    credential,
    signal,
  );
  const reader = new XdrReader(result);
  const status = reader.uint32();
  if (status !== 0) {
    throw new NfsError(
      "mount",
      `Filestore rejected MOUNT with status ${status}; check export access and source-port requirements`,
      { status },
    );
  }

  const fileHandle = reader.opaque(MAX_FILE_HANDLE_BYTES);
  const flavorCount = reader.uint32();
  if (flavorCount > MAX_AUTH_FLAVORS) {
    throw new NfsError("mount", "MOUNT returned too many authentication flavors");
  }

  let supportsAuthSys = false;
  for (let index = 0; index < flavorCount; index += 1) {
    supportsAuthSys ||= reader.uint32() === AUTH_SYS;
  }
  reader.done();

  if (!supportsAuthSys) {
    throw new NfsError("mount", "Filestore export does not accept AUTH_SYS");
  }
  return fileHandle;
}
