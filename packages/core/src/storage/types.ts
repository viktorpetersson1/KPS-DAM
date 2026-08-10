/**
 * Storage abstraction for the KPS DAM (PLAN.md Part 3 / Part 4 REVISED).
 *
 * Local-first MVP: originals and derivatives live on local disk under
 * STORAGE_ROOT (see storage/local.ts). The same `StorageDriver` interface is
 * what the future S3 driver implements when the AWS deployment lands, so app
 * and worker code never touch `fs` or the AWS SDK directly.
 *
 * Key convention (mirrors the planned S3 bucket layout):
 *   originals/{assetId}/{filename}        — the untouched uploaded original
 *   derivatives/{assetId}/{kind}.{ext}    — worker pipeline renditions
 *
 * Keys are always forward-slash separated, relative, and free of `.`/`..`
 * segments — drivers MUST reject anything else (see assertSafeKey in local.ts).
 */

import type { Readable } from "node:stream";

export interface PutOptions {
  /** MIME type to store/serve with the object (S3 ContentType parity). */
  contentType?: string;
}

/** What getStream() resolves to: a readable plus whatever facts are cheap. */
export interface StorageObject {
  stream: Readable;
  /** Known/derived MIME type, when the driver can tell. */
  contentType?: string;
  /** Object size in bytes, when the driver can tell (local: always). */
  bytes?: number;
}

export interface StorageDriver {
  /** Write an object. Parent "directories" are created as needed. */
  put(key: string, data: Buffer | Readable, opts?: PutOptions): Promise<void>;
  /** Open an object for streaming. Rejects with a clear error if missing. */
  getStream(key: string): Promise<StorageObject>;
  exists(key: string): Promise<boolean>;
  /** Idempotent: deleting a missing key is a no-op, not an error. */
  delete(key: string): Promise<void>;
}

/* -------------------------------------------------------------------------- */
/*  Key-convention helpers                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Strip any path components from a client-supplied filename (browsers on
 * Windows can send `C:\Users\x\photo.jpg`) and reject anything that could
 * escape its directory once embedded in a key.
 */
function safeFilename(filename: string): string {
  // Take the basename across both separator styles.
  const base = filename.replace(/\\/g, "/").split("/").filter(Boolean).pop() ?? "";
  if (base === "" || base === "." || base === "..") {
    throw new Error(`Invalid filename for storage key: ${JSON.stringify(filename)}`);
  }
  return base;
}

/** `originals/{assetId}/{filename}` — where an asset's original lives. */
export function originalKey(assetId: string, filename: string): string {
  if (!assetId) throw new Error("originalKey: assetId is required");
  return `originals/${assetId}/${safeFilename(filename)}`;
}

/**
 * `derivatives/{assetId}/{kind}.{ext}` — where a rendition lives.
 * `kind` is a rendition_kind value (thumb, preview, large, …) — typed as
 * string so the worker's superset pipeline types don't couple to the schema.
 */
export function renditionKey(assetId: string, kind: string, ext: string): string {
  if (!assetId) throw new Error("renditionKey: assetId is required");
  if (!/^[a-z0-9_]+$/i.test(kind)) {
    throw new Error(`renditionKey: invalid kind ${JSON.stringify(kind)}`);
  }
  const cleanExt = ext.replace(/^\.+/, "");
  if (!/^[a-z0-9]+$/i.test(cleanExt)) {
    throw new Error(`renditionKey: invalid extension ${JSON.stringify(ext)}`);
  }
  return `derivatives/${assetId}/${kind}.${cleanExt}`;
}
