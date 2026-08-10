/**
 * Storage entry point: `import { getStorage, originalKey } from "@kps-dam/core/storage"`.
 *
 * getStorage() returns the process-wide driver chosen by STORAGE_DRIVER
 * ('local' — the only implementation in the local-first MVP). The commented
 * 's3' branch is the seam where the AWS driver slots in when the deployment
 * phase lands (PLAN.md Part 3), without touching any call sites.
 */

import { LocalStorageDriver } from "./local.js";
import type { StorageDriver } from "./types.js";

export type { PutOptions, StorageDriver, StorageObject } from "./types.js";
export { originalKey, renditionKey } from "./types.js";
export { LocalStorageDriver, assertSafeKey } from "./local.js";

let singleton: StorageDriver | undefined;

/**
 * Process-wide storage driver (lazy singleton, mirrors getDb() in db/index.ts).
 * Driver selection: env STORAGE_DRIVER, default 'local'.
 */
export function getStorage(): StorageDriver {
  if (singleton) return singleton;

  const driver = process.env.STORAGE_DRIVER ?? "local";
  switch (driver) {
    case "local":
      singleton = new LocalStorageDriver();
      return singleton;

    // case "s3":
    //   // AWS phase (PLAN.md Part 3): S3 originals/derivatives buckets via
    //   // @aws-sdk/client-s3 + @aws-sdk/lib-storage (multipart streaming).
    //   //   singleton = new S3StorageDriver({
    //   //     bucket: requireEnv("S3_BUCKET"),
    //   //     region: process.env.AWS_REGION ?? "me-central-1",
    //   //   });
    //   //   return singleton;
    //   throw new Error("STORAGE_DRIVER=s3 is not implemented yet (local-first MVP)");

    default:
      throw new Error(
        `Unknown STORAGE_DRIVER ${JSON.stringify(driver)} — expected 'local' (later: 's3')`,
      );
  }
}

/** Reset the singleton (tests only — lets a test point at a temp root). */
export function resetStorageForTests(): void {
  singleton = undefined;
}
