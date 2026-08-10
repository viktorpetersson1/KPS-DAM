/**
 * Local-disk StorageDriver — the MVP driver (PLAN.md Part 4 REVISED:
 * local-first before AWS).
 *
 * Objects live under STORAGE_ROOT (default ./data/storage, resolved against
 * process.cwd(); gitignored). A storage key maps 1:1 onto a relative file
 * path, so the on-disk tree mirrors the future S3 layout:
 *
 *   {STORAGE_ROOT}/originals/{assetId}/{filename}
 *   {STORAGE_ROOT}/derivatives/{assetId}/{kind}.{ext}
 *
 * Security: keys are untrusted input (they can embed user filenames), so
 * every operation funnels through assertSafeKey — no `..`, no absolute
 * paths, backslashes normalized — plus a resolved-path containment check.
 */

import { createReadStream, createWriteStream } from "node:fs";
import { access, mkdir, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import { getStorageRoot } from "../config.js";
import type { PutOptions, StorageDriver, StorageObject } from "./types.js";

/* -------------------------------------------------------------------------- */
/*  Key sanitisation                                                          */
/* -------------------------------------------------------------------------- */

/**
 * Validate an untrusted storage key and return its clean, forward-slash
 * relative form. Throws on anything that could traverse outside the root.
 */
export function assertSafeKey(key: string): string {
  if (typeof key !== "string" || key.length === 0) {
    throw new Error("Storage key must be a non-empty string");
  }
  // Normalize Windows separators first so `..\..` cannot hide from checks.
  const normalized = key.replace(/\\/g, "/");
  // Absolute paths: POSIX (/x), Windows drive (C:/x) or UNC (//server).
  if (normalized.startsWith("/") || /^[a-zA-Z]:/.test(normalized)) {
    throw new Error(`Storage key must be relative, got: ${JSON.stringify(key)}`);
  }
  // NUL bytes are never legitimate and break fs APIs.
  if (normalized.includes("\0")) {
    throw new Error("Storage key contains a NUL byte");
  }
  const segments = normalized.split("/");
  for (const segment of segments) {
    if (segment === "" || segment === "." || segment === "..") {
      throw new Error(
        `Storage key contains an illegal path segment (${JSON.stringify(segment)}): ${JSON.stringify(key)}`,
      );
    }
  }
  return segments.join("/");
}

/* -------------------------------------------------------------------------- */
/*  Minimal extension → MIME map (local driver only)                          */
/* -------------------------------------------------------------------------- */

/**
 * S3 stores ContentType with the object; a bare filesystem does not, so the
 * local driver derives it from the extension on read. Covers the formats in
 * the audit (PLAN.md Part 1) + pipeline outputs; unknown extensions yield
 * `undefined` and callers fall back to application/octet-stream.
 */
const MIME_BY_EXT: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  heic: "image/heic",
  svg: "image/svg+xml",
  tif: "image/tiff",
  tiff: "image/tiff",
  psd: "image/vnd.adobe.photoshop",
  ai: "application/postscript",
  indd: "application/x-indesign",
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  zip: "application/zip",
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  txt: "text/plain",
  json: "application/json",
};

function mimeFromKey(key: string): string | undefined {
  const ext = key.slice(key.lastIndexOf(".") + 1).toLowerCase();
  return MIME_BY_EXT[ext];
}

/* -------------------------------------------------------------------------- */
/*  Driver                                                                    */
/* -------------------------------------------------------------------------- */

export class LocalStorageDriver implements StorageDriver {
  private readonly root: string;

  /**
   * @param root Absolute (or cwd-relative) directory to store objects under.
   *             Defaults to config.getStorageRoot() (env STORAGE_ROOT).
   */
  constructor(root?: string) {
    this.root = path.resolve(root ?? getStorageRoot());
  }

  /** Resolve a key to an absolute path inside the root — or throw. */
  private resolve(key: string): string {
    const safe = assertSafeKey(key);
    const abs = path.resolve(this.root, safe);
    // Defense in depth: even a sanitised key must land inside the root.
    if (abs !== this.root && !abs.startsWith(this.root + path.sep)) {
      throw new Error(`Storage key escapes the storage root: ${JSON.stringify(key)}`);
    }
    return abs;
  }

  async put(key: string, data: Buffer | Readable, _opts?: PutOptions): Promise<void> {
    // contentType is accepted for interface parity (the S3 driver persists
    // it); locally the MIME type is re-derived from the extension on read.
    const abs = this.resolve(key);
    await mkdir(path.dirname(abs), { recursive: true });
    if (Buffer.isBuffer(data)) {
      await writeFile(abs, data);
    } else {
      await pipeline(data, createWriteStream(abs));
    }
  }

  async getStream(key: string): Promise<StorageObject> {
    const abs = this.resolve(key);
    let bytes: number;
    try {
      const s = await stat(abs);
      if (!s.isFile()) throw new Error(`Storage key is not a file: ${JSON.stringify(key)}`);
      bytes = s.size;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        throw new Error(`Storage object not found: ${JSON.stringify(key)}`);
      }
      throw err;
    }
    return {
      stream: createReadStream(abs),
      contentType: mimeFromKey(key),
      bytes,
    };
  }

  async exists(key: string): Promise<boolean> {
    const abs = this.resolve(key);
    try {
      await access(abs);
      return true;
    } catch {
      return false;
    }
  }

  async delete(key: string): Promise<void> {
    const abs = this.resolve(key);
    try {
      await unlink(abs);
    } catch (err) {
      // Idempotent delete: missing object is fine.
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
  }
}
