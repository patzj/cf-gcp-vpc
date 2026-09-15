# NFS client

A read-only NFSv3 client for GCP Filestore. The core accepts an `NfsTransport`
with readable/writable streams and has no HTTP routing or Worker environment
configuration. The `/workers` entry point supplies the Workers VPC adapter.

## File operations

```typescript
import { NfsFileSystem } from "@cf-gcp-vpc/nfs-client";
import { WorkersVpcTransport } from "@cf-gcp-vpc/nfs-client/workers";

const nfs = new NfsFileSystem({
  transport: new WorkersVpcTransport(env.PRIVATE_NETWORK),
  server: env.FILESTORE_IP,
  exportPath: "/share",
  uid: 1000,
  gid: 1000,
  maxReadBytes: 1024 * 1024,
  timeoutMs: 10_000,
  onOperation: (event) => console.log(JSON.stringify(event)),
});

const bytes = await nfs.readFile("/reports/hello.txt", request.signal);
const verified = await nfs.verifyFile("/reports/hello.txt", {
  bytes: 25,
  sha256: env.NFS_EXPECTED_SHA256,
}, request.signal);
const body = await nfs.readStream("/reports/hello.txt", request.signal);
return new Response(body);
```

- `readFile` returns a `Uint8Array`, bounded by `maxReadBytes`.
- `readStream` returns a `ReadableStream<Uint8Array>`. Consume or cancel it to
  release the connection. Stream failures surface when the body is consumed.
- `verifyFile` reads the file and validates its byte length and SHA-256, returning
  `{ bytes, sha256 }`. A mismatch throws `NfsError` with stage `read`.

Each operation creates and closes its own connection, so the same filesystem
object can serve independent calls. The timeout covers connection setup and
all read requests; an optional caller signal can cancel earlier. Defaults are
1 MiB per file, 64 KiB per read (or the file limit if smaller), and ten seconds.

`onOperation` receives one event at completion, failure, or cancellation:
operation name, server, SHA-256 of the path, delivered/read bytes, elapsed
milliseconds, and an optional error stage. Raw paths and file contents are not
included. Application request IDs can be attached in the callback. Callback
exceptions do not fail reads.

## Lower-level client

`NfsClient` remains available for explicit `connect`, `stat`, `readFile`, and
`close` calls. Its `readFile` returns a stream; EOF, cancellation, and stream
failure close the connection. Callers must close after metadata operations or
setup failures. `NfsFileSystem` wraps this lifecycle for common file operations.

The client supports absolute paths, regular files, and directory traversal.
It rejects symlinks, unsafe path components, oversized files, and reads that
make no progress. Portmapper results are restricted to Filestore's MOUNT port
2050 and NFS port 2049.
