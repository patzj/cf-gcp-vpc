export type NfsErrorStage =
  | "transport"
  | "timeout"
  | "cancelled"
  | "path"
  | "rpcbind"
  | "rpc"
  | "mount"
  | "lookup"
  | "getattr"
  | "read"
  | "protocol";

export class NfsError extends Error {
  readonly stage: NfsErrorStage;
  readonly status?: number;

  constructor(
    stage: NfsErrorStage,
    message: string,
    options: { status?: number; cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = "NfsError";
    this.stage = stage;
    this.status = options.status;
  }
}

export function toNfsError(
  error: unknown,
  stage: NfsErrorStage = "transport",
  message: string = "Unexpected NFS client failure",
): NfsError {
  if (error instanceof NfsError) {
    return error;
  }

  return new NfsError(stage, message, { cause: error });
}

export async function waitFor<T>(
  promise: Promise<T>,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  onStop: () => void,
): Promise<T> {
  if (signal?.aborted) {
    // The caller has already started this promise. Observe its rejection before
    // closing the transport so an aborted write cannot become unhandled.
    void promise.catch(() => undefined);
    onStop();
    throw signalError(signal);
  }

  let timeout: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;

  const stopped = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => {
      reject(new NfsError("timeout", `NFS operation timed out after ${timeoutMs}ms`));
      onStop();
    }, timeoutMs);

    if (signal) {
      abort = () => {
        reject(signalError(signal));
        onStop();
      };
      signal.addEventListener("abort", abort, { once: true });
    }
  });

  try {
    return await Promise.race([promise, stopped]);
  } finally {
    if (timeout !== undefined) {
      clearTimeout(timeout);
    }
    if (signal && abort) {
      signal.removeEventListener("abort", abort);
    }
  }
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw signalError(signal);
  }
}

function signalError(signal: AbortSignal): NfsError {
  const reason = signal.reason;
  const timedOut =
    reason instanceof DOMException && reason.name === "TimeoutError";

  return new NfsError(
    timedOut ? "timeout" : "cancelled",
    timedOut ? "NFS operation timed out" : "NFS operation was cancelled",
    { cause: reason },
  );
}
