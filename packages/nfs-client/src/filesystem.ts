import { NfsClient, type NfsClientOptions } from "./client";
import { NfsError, toNfsError, type NfsErrorStage } from "./errors";

export interface NfsOperation {
  operation: "readFile" | "readStream" | "verifyFile";
  server: string;
  pathHash: string;
  bytes: number;
  latencyMs: number;
  errorStage?: NfsErrorStage;
}

export interface NfsFileSystemOptions extends NfsClientOptions {
  /** Called once on completion, failure, or stream cancellation. */
  onOperation?: (operation: NfsOperation) => void;
}

export interface NfsFileDigest {
  bytes: number;
  sha256: string;
}

/** Each operation owns its connection and closes it when the read ends. */
export class NfsFileSystem {
  constructor(private readonly options: NfsFileSystemOptions) {}

  readFile(path: string, signal?: AbortSignal): Promise<Uint8Array> {
    return this.readContents(path, "readFile", (contents) => contents, signal);
  }

  verifyFile(
    path: string,
    expected: NfsFileDigest,
    signal?: AbortSignal,
  ): Promise<NfsFileDigest> {
    return this.readContents(path, "verifyFile", async (contents) => {
      const digest = await sha256(contents);
      if (contents.length !== expected.bytes || digest !== expected.sha256) {
        throw new NfsError("read", "File size or SHA-256 did not match");
      }
      return { bytes: contents.length, sha256: digest };
    }, signal);
  }

  async readStream(path: string, signal?: AbortSignal): Promise<ReadableStream<Uint8Array>> {
    const { source, finish } = await this.openFile(path, "readStream", signal);
    const reader = source.getReader();
    let bytes = 0;
    let cancelled = false;

    return new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const result = await reader.read();
          if (cancelled) return;
          if (result.done) {
            reader.releaseLock();
            await finish(bytes);
            controller.close();
          } else {
            bytes += result.value.length;
            controller.enqueue(result.value);
          }
        } catch (error) {
          if (cancelled) return;
          reader.releaseLock();
          const nfsError = toNfsError(error);
          await finish(bytes, nfsError);
          controller.error(nfsError);
        }
      },
      async cancel(reason) {
        cancelled = true;
        try {
          await reader.cancel(reason);
        } finally {
          reader.releaseLock();
          await finish(bytes, new NfsError("cancelled", "NFS file stream was cancelled"));
        }
      },
    }, { highWaterMark: 0 });
  }

  private async readContents<T>(
    path: string,
    operation: NfsOperation["operation"],
    transform: (contents: Uint8Array) => T | Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    const { source, finish } = await this.openFile(path, operation, signal);
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      for await (const chunk of source) {
        chunks.push(chunk);
        bytes += chunk.length;
      }
      const contents = new Uint8Array(bytes);
      let offset = 0;
      for (const chunk of chunks) {
        contents.set(chunk, offset);
        offset += chunk.length;
      }
      const result = await transform(contents);
      await finish(bytes);
      return result;
    } catch (error) {
      const nfsError = toNfsError(error);
      await finish(bytes, nfsError);
      throw nfsError;
    }
  }

  private async openFile(
    path: string,
    operation: NfsOperation["operation"],
    signal?: AbortSignal,
  ) {
    const startedAt = Date.now();
    const deadline = AbortSignal.timeout(this.options.timeoutMs ?? 10_000);
    const operationSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
    const pathHash = this.options.onOperation
      ? await sha256(new TextEncoder().encode(path))
      : "";
    const client = new NfsClient(this.options);
    let finished = false;
    const finish = async (bytes: number, error?: NfsError) => {
      if (finished) return;
      finished = true;
      await client.close();
      try {
        this.options.onOperation?.({
          operation,
          server: this.options.server,
          pathHash,
          bytes,
          latencyMs: Date.now() - startedAt,
          errorStage: error?.stage,
        });
      } catch {
        // An application's logging callback must not break a file read.
      }
    };

    try {
      await client.connect(operationSignal);
      const source = await client.readFile(path, operationSignal);
      return { source, finish };
    } catch (error) {
      const nfsError = toNfsError(error);
      await finish(0, nfsError);
      throw nfsError;
    }
  }
}

async function sha256(value: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(value).buffer);
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}
