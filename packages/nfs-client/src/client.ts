import { NfsError, throwIfAborted, toNfsError, waitFor } from "./errors";
import { MOUNT_PROGRAM, MOUNT_VERSION, mountExport } from "./mount";
import {
  NFS_PROGRAM,
  NFS_VERSION,
  getAttributes,
  lookup,
  read,
  type NfsAttributes,
} from "./nfs3";
import { authSysCredential, RpcConnection } from "./rpc";
import { getPort, probePortmapper } from "./rpcbind";
import type { NfsTransport } from "./transport";

const PORTMAPPER_PORT = 111;
const FILESTORE_MOUNT_PORT = 2050;
const FILESTORE_NFS_PORT = 2049;
const MAX_RPC_RECORD_BYTES = 2 * 1024 * 1024;
const MAX_PATH_BYTES = 4096;

export interface NfsClientOptions {
  transport: NfsTransport;
  server: string;
  exportPath: string;
  uid: number;
  gid: number;
  maxReadBytes?: number;
  readChunkBytes?: number;
  timeoutMs?: number;
}

interface ResolvedPath {
  handle: Uint8Array;
  attributes: NfsAttributes;
}

export class NfsClient {
  private readonly transport: NfsTransport;
  private readonly server: string;
  private readonly exportPath: string;
  private readonly uid: number;
  private readonly gid: number;
  private readonly maxReadBytes: number;
  private readonly readChunkBytes: number;
  private readonly timeoutMs: number;
  private readonly credential;
  private rootHandle?: Uint8Array;
  private nfs?: RpcConnection;
  private streaming = false;

  constructor(options: NfsClientOptions) {
    this.transport = options.transport;
    this.server = requiredString(options.server, "server");
    this.exportPath = validateExportPath(options.exportPath);
    this.uid = uint32(options.uid, "uid");
    this.gid = uint32(options.gid, "gid");
    this.maxReadBytes = positiveInteger(
      options.maxReadBytes ?? 1024 * 1024,
      "maxReadBytes",
    );
    this.readChunkBytes = positiveInteger(
      options.readChunkBytes ?? Math.min(64 * 1024, this.maxReadBytes),
      "readChunkBytes",
    );
    this.timeoutMs = positiveInteger(options.timeoutMs ?? 10_000, "timeoutMs");
    if (this.readChunkBytes > this.maxReadBytes) {
      throw new RangeError("readChunkBytes cannot exceed maxReadBytes");
    }
    this.credential = authSysCredential(this.uid, this.gid);
  }

  async connect(signal?: AbortSignal): Promise<void> {
    if (this.nfs || this.rootHandle) {
      throw new NfsError("transport", "NFS client is already connected");
    }

    let portmapper: RpcConnection | undefined;
    let mount: RpcConnection | undefined;

    try {
      portmapper = await this.openRpc(PORTMAPPER_PORT, signal);
      await probePortmapper(portmapper, signal);
      const mountPort = await getPort(
        portmapper,
        MOUNT_PROGRAM,
        MOUNT_VERSION,
        signal,
      );
      const nfsPort = await getPort(
        portmapper,
        NFS_PROGRAM,
        NFS_VERSION,
        signal,
      );

      if (mountPort !== FILESTORE_MOUNT_PORT) {
        throw new NfsError(
          "rpcbind",
          `Rejected unexpected MOUNT TCP port ${mountPort}`,
        );
      }
      if (nfsPort !== FILESTORE_NFS_PORT) {
        throw new NfsError(
          "rpcbind",
          `Rejected unexpected NFS TCP port ${nfsPort}`,
        );
      }

      mount = await this.openRpc(mountPort, signal);
      this.rootHandle = await mountExport(
        mount,
        this.exportPath,
        this.credential,
        signal,
      );
      this.nfs = await this.openRpc(nfsPort, signal);
    } catch (error) {
      await this.close();
      throw toNfsError(error, "transport", "Failed to connect to Filestore");
    } finally {
      await portmapper?.close();
      await mount?.close();
    }
  }

  async stat(path: string, signal?: AbortSignal): Promise<NfsAttributes> {
    this.assertAvailable();
    return (await this.resolvePath(path, signal)).attributes;
  }

  async readFile(
    path: string,
    signal?: AbortSignal,
  ): Promise<ReadableStream<Uint8Array>> {
    this.assertAvailable();
    const resolved = await this.resolvePath(path, signal);
    if (resolved.attributes.type === "symlink") {
      throw new NfsError("path", "Symbolic links are not supported");
    }
    if (resolved.attributes.type !== "regular") {
      throw new NfsError("read", "NFS path is not a regular file");
    }
    if (resolved.attributes.size > BigInt(this.maxReadBytes)) {
      throw new NfsError(
        "read",
        `NFS file exceeds the ${this.maxReadBytes}-byte limit`,
      );
    }

    this.streaming = true;
    let offset = 0n;
    let total = 0;
    const rpc = this.nfs!;

    return new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        try {
          if (total === this.maxReadBytes) {
            throw new NfsError("read", "NFS read reached the configured limit before EOF");
          }
          const result = await read(
            rpc,
            this.credential,
            resolved.handle,
            offset,
            Math.min(this.readChunkBytes, this.maxReadBytes - total),
            signal,
          );

          if (result.data.length === 0 && !result.eof) {
            throw new NfsError("read", "NFS READ made no progress");
          }
          if (total + result.data.length > this.maxReadBytes) {
            throw new NfsError("read", "NFS read exceeded the configured limit");
          }

          if (result.data.length > 0) {
            controller.enqueue(result.data);
            offset += BigInt(result.data.length);
            total += result.data.length;
          }
          if (result.eof) {
            controller.close();
            await this.close();
          }
        } catch (error) {
          controller.error(error);
          await this.close();
        }
      },
      cancel: async () => {
        await this.close();
      },
    });
  }

  async close(): Promise<void> {
    const rpc = this.nfs;
    this.nfs = undefined;
    this.rootHandle = undefined;
    this.streaming = false;
    await rpc?.close();
  }

  private async resolvePath(
    path: string,
    signal?: AbortSignal,
  ): Promise<ResolvedPath> {
    const components = pathComponents(path);
    const rpc = this.nfs!;
    let handle = this.rootHandle!;
    let attributes = await getAttributes(rpc, this.credential, handle, signal);

    for (const [index, component] of components.entries()) {
      if (attributes.type !== "directory") {
        throw new NfsError("lookup", "A parent path component is not a directory");
      }

      const result = await lookup(
        rpc,
        this.credential,
        handle,
        component,
        signal,
      );
      handle = result.handle;
      attributes =
        result.attributes ??
        (await getAttributes(rpc, this.credential, handle, signal));

      if (attributes.type === "symlink") {
        throw new NfsError("path", "Symbolic links are not supported");
      }
      if (index < components.length - 1 && attributes.type !== "directory") {
        throw new NfsError("lookup", "A parent path component is not a directory");
      }
    }

    return { handle, attributes };
  }

  private async openRpc(
    port: number,
    signal?: AbortSignal,
  ): Promise<RpcConnection> {
    throwIfAborted(signal);
    let lateConnectionClosed = false;
    const connectionPromise = this.transport.connect(this.server, port);
    const connection = await waitFor(
      connectionPromise,
      this.timeoutMs,
      signal,
      () => {
        lateConnectionClosed = true;
        void connectionPromise.then((value) => value.close()).catch(() => undefined);
      },
    );

    if (lateConnectionClosed) {
      await connection.close();
      throw new NfsError("timeout", "NFS TCP connection completed after timeout");
    }
    return new RpcConnection(connection, this.timeoutMs, MAX_RPC_RECORD_BYTES);
  }

  private assertAvailable(): void {
    if (!this.nfs || !this.rootHandle) {
      throw new NfsError("transport", "NFS client is not connected");
    }
    if (this.streaming) {
      throw new NfsError("read", "An NFS file stream is already active");
    }
  }
}

function pathComponents(path: string): string[] {
  if (!path.startsWith("/")) {
    throw new NfsError("path", "NFS path must be absolute");
  }
  if (new TextEncoder().encode(path).length > MAX_PATH_BYTES) {
    throw new NfsError("path", "NFS path is too long");
  }
  if (path === "/") {
    return [];
  }

  const components = path.slice(1).split("/");
  for (const component of components) {
    if (component === "" || component === "." || component === "..") {
      throw new NfsError("path", "NFS path contains an invalid component");
    }
    if (component.includes("\0")) {
      throw new NfsError("path", "NFS path contains a NUL byte");
    }
    if (new TextEncoder().encode(component).length > 255) {
      throw new NfsError("path", "NFS path component exceeds 255 bytes");
    }
  }
  return components;
}

function validateExportPath(path: string): string {
  pathComponents(path);
  return path;
}

function requiredString(value: string, name: string): string {
  if (value.trim() === "") {
    throw new TypeError(`${name} must not be empty`);
  }
  return value;
}

function uint32(value: number, name: string): number {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff_ffff) {
    throw new RangeError(`${name} must be a uint32`);
  }
  return value;
}

function positiveInteger(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive integer`);
  }
  return value;
}
