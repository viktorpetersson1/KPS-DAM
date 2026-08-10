/**
 * Media worker entrypoint — SQS long-poll consumer (PLAN.md Part 3).
 *
 * Runs as a Fargate service scaled 0→N on media-jobs queue depth. Per message:
 *
 *   1. download the original from the originals bucket to a per-job tmp dir
 *   2. run the derivative pipeline (pipeline.ts dispatch)
 *   3. upload renditions to the derivatives bucket under {publicId}/{kind}.{ext}
 *      — the key shape CloudFront's /f/* behavior maps onto directly
 *   4. record renditions + asset fields in Postgres        ← TODO(phase-1)
 *   5. delete the message (failures redrive to the DLQ via queue policy)
 *
 * Phase-1 wiring points are marked TODO(phase-1) — this file is the skeleton
 * with the S3/SQS/pipeline mechanics in place and the DB seam left open until
 * packages/core's Drizzle schema lands on disk.
 */

import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline as streamPipeline } from 'node:stream/promises';

import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import {
  DeleteMessageCommand,
  ReceiveMessageCommand,
  SQSClient,
  type Message,
} from '@aws-sdk/client-sqs';

// TODO(phase-1): Postgres wiring — the Drizzle schema in @kps-dam/core
// (packages/core/src/db/schema.ts) is the single contract shared by app,
// worker, and migration ETL; core also ships the pg-backed client factory:
// import { eq } from 'drizzle-orm';
// import { createDb, schema } from '@kps-dam/core';
// (Do NOT add a parallel postgres-js client here — one driver, one factory.)

import {
  collectAssetPatch,
  createExec,
  runPipeline,
  type RenditionResult,
} from './pipeline.js';

/* ========================================================================== *
 * Configuration (injected by the Fargate task definition — see sst.config.ts).
 * ========================================================================== */

interface WorkerConfig {
  region: string;
  queueUrl: string;
  originalsBucket: string;
  derivativesBucket: string;
  /** Optional until TODO(phase-1) DB wiring lands. */
  databaseUrl?: string;
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable ${name}`);
  return value;
}

function loadConfig(): WorkerConfig {
  return {
    region: process.env.AWS_REGION ?? 'me-central-1', // PLAN: UAE data residency
    queueUrl: requireEnv('MEDIA_QUEUE_URL'),
    originalsBucket: requireEnv('ORIGINALS_BUCKET'),
    derivativesBucket: requireEnv('DERIVATIVES_BUCKET'),
    databaseUrl: process.env.DATABASE_URL,
  };
}

/* ========================================================================== *
 * Job message contract (producer: the Next.js app after upload / the ETL).
 * ========================================================================== */

interface MediaJob {
  /** assets.id */
  assetId: string;
  /** assets.public_id (nanoid) — derivative S3 keys are publicId-scoped so a
   *  key rotation revokes public /f/ links without touching the asset row. */
  publicId: string;
  /** Object key of the original in the originals bucket. */
  originalKey: string;
  mime: string;
  /** Original filename — its extension drives dispatch for sniff-hostile
   *  formats (.ai arrives as application/pdf, .indd as octet-stream). */
  filename: string;
}

const REQUIRED_JOB_FIELDS = ['assetId', 'publicId', 'originalKey', 'mime', 'filename'] as const;

// TODO(phase-1): replace with a zod schema exported from @kps-dam/core so the
// producer (app) and consumer (worker) cannot drift.
function parseJob(body: string | undefined): MediaJob {
  if (!body) throw new Error('SQS message has no body');
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch {
    throw new Error('SQS message body is not valid JSON');
  }
  const job = raw as Partial<MediaJob>;
  for (const field of REQUIRED_JOB_FIELDS) {
    if (typeof job[field] !== 'string' || job[field].length === 0) {
      throw new Error(`media job is missing required field "${field}"`);
    }
  }
  return job as MediaJob;
}

/* ========================================================================== *
 * Minimal structured logging (JSON lines → CloudWatch).
 * ========================================================================== */

function log(message: string, fields: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ ts: new Date().toISOString(), level: 'info', message, ...fields }));
}

function logError(message: string, err: unknown, fields: Record<string, unknown> = {}): void {
  console.error(
    JSON.stringify({
      ts: new Date().toISOString(),
      level: 'error',
      message,
      error: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
      ...fields,
    }),
  );
}

/* ========================================================================== *
 * S3 helpers.
 * ========================================================================== */

async function downloadToFile(s3: S3Client, bucket: string, key: string, destPath: string): Promise<void> {
  const response = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  if (!response.Body) throw new Error(`s3://${bucket}/${key} returned an empty body`);
  await streamPipeline(response.Body as Readable, createWriteStream(destPath));
}

interface UploadedRendition extends RenditionResult {
  key: string;
  bytes: number;
}

/** `{publicId}/{kind}{ext}` — CloudFront's /f/* behavior serves the derivatives
 *  bucket directly, so this key IS the public URL path (PLAN Part 3). */
function derivativeKey(publicId: string, rendition: RenditionResult): string {
  return `${publicId}/${rendition.kind}${path.extname(rendition.localPath!)}`;
}

async function uploadRenditions(
  s3: S3Client,
  bucket: string,
  job: MediaJob,
  results: readonly RenditionResult[],
): Promise<UploadedRendition[]> {
  const uploaded: UploadedRendition[] = [];
  for (const rendition of results) {
    if (!rendition.localPath) continue; // placeholder marker — nothing to upload (and not persistable: asset_renditions.s3_key is NOT NULL)
    const { size } = await stat(rendition.localPath);
    const key = derivativeKey(job.publicId, rendition);
    await s3.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: createReadStream(rendition.localPath),
        ContentLength: size,
        ContentType: rendition.contentType,
        // Immutable: re-derivation writes the same keys, and public /f/ links
        // are revoked by publicId rotation, not by cache purge.
        CacheControl: 'public, max-age=31536000, immutable',
      }),
    );
    uploaded.push({ ...rendition, key, bytes: size });
  }
  return uploaded;
}

/* ========================================================================== *
 * Message handling.
 * ========================================================================== */

async function handleMessage(
  config: WorkerConfig,
  sqs: SQSClient,
  s3: S3Client,
  message: Message,
): Promise<void> {
  const job = parseJob(message.Body);
  const startedAt = Date.now();
  const workDir = await mkdtemp(path.join(os.tmpdir(), 'kps-dam-'));

  try {
    // 1. Original → tmp, preserving the extension (dispatch is extension-aware).
    const localPath = path.join(workDir, `original${path.extname(job.filename).toLowerCase()}`);
    await downloadToFile(s3, config.originalsBucket, job.originalKey, localPath);

    // 2. Derivatives.
    const results = await runPipeline(
      { localPath, assetId: job.assetId, mime: job.mime },
      { outDir: path.join(workDir, 'out'), exec: createExec() },
    );

    // 3. Upload.
    const uploaded = await uploadRenditions(s3, config.derivativesBucket, job, results);

    // 4. Persist.
    const assetPatch = collectAssetPatch(results);
    // TODO(phase-1): transactional Drizzle write (column names below match
    // packages/core/src/db/schema.ts — keep them in sync) —
    //   const db = createDb({ connectionString: config.databaseUrl!, max: 2 });
    //   await db.transaction(async (tx) => {
    //     await tx.delete(schema.assetRenditions)
    //       .where(eq(schema.assetRenditions.assetId, job.assetId));   // idempotent re-derivation
    //     await tx.insert(schema.assetRenditions)
    //       .values(uploaded.map((u) => ({ assetId: job.assetId, kind: u.kind, s3Key: u.key,
    //                                      mime: u.contentType, width: u.width,
    //                                      height: u.height, bytes: u.bytes })));
    //     await tx.update(schema.assets)
    //       .set({ width: assetPatch.width, height: assetPatch.height,
    //              pages: assetPatch.pages, durationSeconds: assetPatch.durationSeconds,
    //              phash: assetPatch.phash, dominantColors: assetPatch.dominantColors,
    //              exif: assetPatch.exif, updatedAt: new Date() })
    //       .where(eq(schema.assets.id, job.assetId));
    //   });
    // NOTE: schema has no derive-status/error column yet and `placeholder`
    // results are not persistable (asset_renditions.s3_key NOT NULL) — decide
    // in phase-1 how "no preview available" / "derivation failed" is recorded.
    // TODO(phase-1): write an `events` row (analytics) for derivation success/failure.

    log('job complete', {
      assetId: job.assetId,
      renditions: uploaded.map((u) => u.key),
      patch: { ...assetPatch, exif: assetPatch.exif ? '<extracted>' : undefined },
      ms: Date.now() - startedAt,
    });

    // 5. Ack. Only after every side effect succeeded — a crash before this
    // point redelivers the message, and the pipeline is idempotent (same keys).
    await sqs.send(new DeleteMessageCommand({ QueueUrl: config.queueUrl, ReceiptHandle: message.ReceiptHandle }));
  } catch (err) {
    // No delete → the message reappears after the visibility timeout; the queue
    // redrive policy moves repeat offenders to the DLQ (alarmed in sst.config.ts).
    // TODO(phase-1): Sentry capture + mark assets.derive_error for the admin UI.
    logError('job failed', err, { assetId: job.assetId, ms: Date.now() - startedAt });
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

/* ========================================================================== *
 * Main loop — long poll, one message at a time.
 *
 * Concurrency comes from Fargate task count (scale on queue depth), not from
 * in-process parallelism: media jobs are memory/CPU-bound (sharp on 45MP
 * originals, ffmpeg transcodes), so one job per task keeps sizing predictable.
 * ========================================================================== */

let shuttingDown = false;

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    shuttingDown = true;
    log('shutdown requested — finishing in-flight work, then exiting', { signal });
    // NOTE: the Fargate stopTimeout must exceed long-poll wait (20s) + the
    // in-flight job's worst case, or the task is killed mid-transcode (the
    // message then simply redelivers — safe, but wasteful).
  });
}

async function main(): Promise<void> {
  const config = loadConfig();
  const sqs = new SQSClient({ region: config.region });
  const s3 = new S3Client({ region: config.region });

  log('worker started', { queueUrl: config.queueUrl, region: config.region });

  while (!shuttingDown) {
    const { Messages: messages } = await sqs.send(
      new ReceiveMessageCommand({
        QueueUrl: config.queueUrl,
        MaxNumberOfMessages: 1,
        WaitTimeSeconds: 20, // long poll — near-zero empty-receive cost at scale-to-zero
        // Visibility timeout is inherited from the queue; it must exceed the
        // worst-case job (see TIMEOUTS in pipeline.ts).
        // TODO(phase-1): ChangeMessageVisibility heartbeat during long video
        // transcodes so the timeout can stay tight for the common (image) case.
      }),
    );

    for (const message of messages ?? []) {
      await handleMessage(config, sqs, s3, message);
    }
  }

  log('worker stopped');
}

main().catch((err) => {
  logError('worker crashed', err);
  process.exitCode = 1;
});
