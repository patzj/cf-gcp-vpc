export interface NfsConnection {
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<Uint8Array>;
  close(): Promise<void>;
}

export interface NfsTransport {
  connect(host: string, port: number): Promise<NfsConnection>;
}
