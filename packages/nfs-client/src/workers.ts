import type { NfsConnection, NfsTransport } from "./transport";

export interface PrivateNetworkBinding {
  connect(address: { hostname: string; port: number }):
    | Promise<Pick<Socket, "readable" | "writable" | "close">>
    | Pick<Socket, "readable" | "writable" | "close">;
}

/** Adapts a Workers VPC Network binding to the NFS client's TCP transport. */
export class WorkersVpcTransport implements NfsTransport {
  constructor(private readonly network: PrivateNetworkBinding) {}

  async connect(host: string, port: number): Promise<NfsConnection> {
    const socket = await this.network.connect({ hostname: host, port });
    return {
      readable: socket.readable as ReadableStream<Uint8Array>,
      writable: socket.writable as WritableStream<Uint8Array>,
      close: () => socket.close(),
    };
  }
}
