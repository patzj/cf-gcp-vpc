import { NfsError } from "./errors";
import { NO_CREDENTIAL, type RpcConnection } from "./rpc";
import { XdrReader, XdrWriter } from "./xdr";

const PORTMAP_PROGRAM = 100000;
const PORTMAP_VERSION = 2;
const PORTMAP_NULL = 0;
const PORTMAP_GETPORT = 3;
const IPPROTO_TCP = 6;

export async function probePortmapper(
  rpc: RpcConnection,
  signal?: AbortSignal,
): Promise<void> {
  const result = await rpc.call(
    PORTMAP_PROGRAM,
    PORTMAP_VERSION,
    PORTMAP_NULL,
    new Uint8Array(),
    NO_CREDENTIAL,
    signal,
  );
  if (result.length !== 0) {
    throw new NfsError("rpcbind", "Portmapper NULL returned unexpected data");
  }
}

export async function getPort(
  rpc: RpcConnection,
  program: number,
  version: number,
  signal?: AbortSignal,
): Promise<number> {
  const argumentsBody = new XdrWriter()
    .uint32(program)
    .uint32(version)
    .uint32(IPPROTO_TCP)
    .uint32(0)
    .finish();
  const result = await rpc.call(
    PORTMAP_PROGRAM,
    PORTMAP_VERSION,
    PORTMAP_GETPORT,
    argumentsBody,
    NO_CREDENTIAL,
    signal,
  );
  const reader = new XdrReader(result);
  const port = reader.uint32();
  reader.done();

  if (port === 0 || port > 65535) {
    throw new NfsError(
      "rpcbind",
      `Portmapper did not return a TCP port for ${program}/${version}`,
    );
  }
  return port;
}
