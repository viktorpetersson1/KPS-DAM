#!/usr/bin/env node
/**
 * bynder-export.mjs — Step-0 raw Bynder exporter (docs/PLAN.md, Part 4, "Step 0").
 *
 * Archives EVERYTHING the Bynder API v4 returns, verbatim, before any contract /
 * API-access surprise can take it away. Raw-first: no transformation happens here —
 * the ETL into our Postgres schema runs later against these files and can always
 * be re-run without touching Bynder again.
 *
 * Outputs (under --out <dir>):
 *   metaproperties.json       raw taxonomy tree (IDs / labels / hierarchy / options)
 *   media.jsonl               one raw media object per line (all pages, versions=1)
 *   originals/{id}/{file}     original binaries, streamed; {file}.sha256 sidecar
 *   collections.jsonl         one raw collection object per line
 *   collection_media.jsonl    per collection: { collectionId, fetchedAt, media: <raw> }
 *   tags.jsonl                one raw tag object per line
 *   manifest.json             resume state (section done flags + per-asset originals map)
 *   report.json               reconciliation report vs. the 2026-08-10 audit numbers
 *
 * Usage:
 *   BYNDER_TOKEN=xxx node bynder-export.mjs --out ./export [--skip-originals]
 *        [--only media --only originals] [--concurrency 4]
 *   (Node >= 20.6 can load env from a file: node --env-file=.env bynder-export.mjs ...)
 *
 * Zero npm dependencies — native fetch, node:fs, node:path, node:crypto only.
 *
 * Resumability: manifest.json is written atomically (tmp + rename) after every
 * 25 downloaded originals and at every section boundary. Completed sections and
 * completed per-asset downloads are skipped on re-run. To force a section to
 * re-export, delete its entry under "sections" in manifest.json (the metadata
 * sections rewrite their output file from scratch, so no duplicate lines).
 *
 * Rate limits (Bynder: 4,500 req / 5 min ≈ 15 rps): we self-throttle to ~5 req/s
 * with a token bucket, sleep 5 minutes on HTTP 429 (the window resets), and retry
 * 5xx with exponential backoff. Presigned-S3 downloads bypass the bucket — they
 * do not hit the Bynder API host.
 */

import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { parseArgs } from 'node:util';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const SECTIONS = ['metaproperties', 'media', 'originals', 'collections', 'tags'];

const API_RATE_PER_SEC = 5;          // token-bucket refill rate (Bynder window = 4500/5min)
const API_BURST = 5;                 // bucket capacity
const RATE_LIMIT_SLEEP_MS = 5 * 60_000; // on 429: sit out a full Bynder window
const SERVER_ERROR_TRIES = 3;        // 5xx / network: 2s, 8s, 32s then give up
const API_TIMEOUT_MS = 120_000;      // per metadata API call
const DOWNLOAD_TIMEOUT_MS = 60 * 60_000; // per original-download attempt (multi-GB MOVs)
const DOWNLOAD_TRIES = 3;            // full attempts per asset (fresh presigned URL each)
const MANIFEST_FLUSH_EVERY = 25;     // originals completed between atomic manifest writes

const MEDIA_PAGE_LIMIT = 1000;       // Bynder maximum for /media
const COLLECTIONS_PAGE_LIMIT = 50;   // Bynder maximum for /collections
const TAGS_PAGE_LIMIT = 1000;
const MAX_PAGES = 10_000;            // runaway-pagination guard

/**
 * Reconciliation targets — the audit numbers from PLAN.md Part 1 (2026-08-10).
 * The live portal keeps growing, so mismatches are WARN (investigate), not FAIL.
 */
const AUDIT = {
  totalMedia: 12_207,
  photographyAssets: 10_162, // "Asset Type" metaproperty = Photography
  jpegAssets: 8_921,         // extension jpg + jpeg
  collectionsTotal: 388,
  collectionsPublished: 385,
  year2025Assets: 1_823,     // "Year" metaproperty = 2025
};

const TOKEN_SCOPES_HELP = `
Bynder rejected the token (HTTP %STATUS%).
BYNDER_TOKEN must be a *permanent* API token carrying at least these scopes:

    assets:read   collections:read   meta.assetbank:read

Permanent tokens are created by a portal admin (Robert Mitchell) in Bynder:
Settings -> Advanced -> Portal settings -> API tokens.
Regenerate the token with the scopes above and re-run — the export resumes
where it left off.`;

// ---------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------

const log = (msg) => console.log(`[${new Date().toISOString()}] ${msg}`);
const warn = (msg) => console.warn(`[${new Date().toISOString()}] WARN ${msg}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Make a Bynder-supplied name safe as a single Windows/POSIX path segment. */
function sanitizeFileName(name) {
  const cleaned = String(name)
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, '_') // reserved + control chars
    .replace(/^\.+/, '_')                        // no leading dots ("..", hidden files)
    .replace(/[. ]+$/, '')                       // Windows: no trailing dot/space
    .trim();
  return cleaned || 'unnamed';
}

/** Best-effort original filename for an asset; presigned URL basename wins. */
function originalFileName(asset, presignedUrl) {
  if (presignedUrl) {
    try {
      const base = decodeURIComponent(new URL(presignedUrl).pathname.split('/').pop() ?? '');
      if (base) return sanitizeFileName(base);
    } catch { /* fall through to metadata-derived name */ }
  }
  if (asset.fileName) return sanitizeFileName(asset.fileName);
  const ext = Array.isArray(asset.extension) ? asset.extension[0] : asset.extension;
  return sanitizeFileName(`${asset.name ?? asset.id}${ext ? `.${ext}` : ''}`);
}

/** Append-oriented JSONL writer with backpressure. */
function openJsonlWriter(filePath) {
  const ws = createWriteStream(filePath); // truncates: sections rewrite whole files
  return {
    async write(obj) {
      if (!ws.write(`${JSON.stringify(obj)}\n`)) await once(ws, 'drain');
    },
    close() {
      return new Promise((resolve, reject) =>
        ws.end((err) => (err ? reject(err) : resolve())));
    },
  };
}

/** Stream a JSONL file line-by-line, invoking fn(parsedObject) per line. */
async function eachJsonlLine(filePath, fn) {
  const rl = readline.createInterface({
    input: createReadStream(filePath, 'utf8'),
    crlfDelay: Infinity,
  });
  for await (const line of rl) {
    const trimmed = line.trim();
    if (trimmed) await fn(JSON.parse(trimmed));
  }
}

// ---------------------------------------------------------------------------
// Rate limiting + API client
// ---------------------------------------------------------------------------

/** Classic token bucket: `capacity` burst, `ratePerSec` sustained. */
class TokenBucket {
  constructor(ratePerSec, capacity) {
    this.ratePerSec = ratePerSec;
    this.capacity = capacity;
    this.tokens = capacity;
    this.lastRefill = Date.now();
  }

  #refill() {
    const now = Date.now();
    this.tokens = Math.min(
      this.capacity,
      this.tokens + ((now - this.lastRefill) / 1000) * this.ratePerSec,
    );
    this.lastRefill = now;
  }

  async take() {
    for (;;) {
      this.#refill();
      if (this.tokens >= 1) {
        this.tokens -= 1;
        return;
      }
      await sleep(Math.ceil(((1 - this.tokens) / this.ratePerSec) * 1000));
    }
  }
}

class AuthError extends Error {
  constructor(status) {
    super(TOKEN_SCOPES_HELP.replace('%STATUS%', String(status)));
    this.name = 'AuthError';
    this.status = status;
  }
}

function createApiClient({ base, token }) {
  const bucket = new TokenBucket(API_RATE_PER_SEC, API_BURST);

  /**
   * GET a Bynder API path. Returns { json, text }.
   * Policy: 401/403 -> fatal AuthError with scope help; 429 -> sleep 5 min and
   * retry indefinitely (the window WILL reset); 5xx / network -> exponential
   * backoff, SERVER_ERROR_TRIES attempts, then throw.
   */
  return async function apiGet(apiPath) {
    const url = `${base}${apiPath}`;
    for (let attempt = 1; ; attempt++) {
      await bucket.take(); // every attempt costs a token — retries are requests too
      let res;
      try {
        res = await fetch(url, {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(API_TIMEOUT_MS),
        });
      } catch (err) { // network / DNS / timeout — treat like a 5xx
        if (attempt >= SERVER_ERROR_TRIES) {
          throw new Error(`GET ${apiPath} failed after ${attempt} attempts: ${err.message}`);
        }
        const backoff = 2000 * 4 ** (attempt - 1);
        warn(`GET ${apiPath} network error (${err.message}); retry in ${backoff / 1000}s`);
        await sleep(backoff);
        continue;
      }

      if (res.status === 401 || res.status === 403) throw new AuthError(res.status);

      if (res.status === 429) {
        const retryAfter = Number(res.headers.get('retry-after'));
        const waitMs = Number.isFinite(retryAfter) && retryAfter > 0
          ? retryAfter * 1000
          : RATE_LIMIT_SLEEP_MS;
        warn(`HTTP 429 on ${apiPath} — sleeping ${Math.round(waitMs / 1000)}s for the rate window`);
        await sleep(waitMs);
        continue; // 429 never counts against the retry budget
      }

      if (res.status >= 500) {
        if (attempt >= SERVER_ERROR_TRIES) {
          throw new Error(`GET ${apiPath} failed: HTTP ${res.status} after ${attempt} attempts`);
        }
        const backoff = 2000 * 4 ** (attempt - 1);
        warn(`HTTP ${res.status} on ${apiPath}; retry in ${backoff / 1000}s`);
        await sleep(backoff);
        continue;
      }

      if (!res.ok) {
        throw new Error(`GET ${apiPath} failed: HTTP ${res.status} ${await res.text().catch(() => '')}`);
      }

      const text = await res.text();
      return { json: JSON.parse(text), text };
    }
  };
}

// ---------------------------------------------------------------------------
// Manifest (resume state)
// ---------------------------------------------------------------------------

async function loadManifest(manifestPath) {
  if (existsSync(manifestPath)) {
    const parsed = JSON.parse(await fsp.readFile(manifestPath, 'utf8'));
    log(`Resuming from existing manifest (${Object.keys(parsed.originals ?? {}).length} originals recorded)`);
    return { version: 1, sections: {}, originals: {}, ...parsed };
  }
  return {
    version: 1,
    startedAt: new Date().toISOString(),
    sections: {},   // sectionName -> { done: true, at, count? }
    originals: {},  // bynderId -> { done, bytes, sha256, file, at }
  };
}

/** Atomic write: tmp file + rename, so a crash never leaves a torn manifest. */
async function saveManifest(manifestPath, manifest) {
  manifest.updatedAt = new Date().toISOString();
  const tmp = `${manifestPath}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(manifest, null, 2));
  await fsp.rename(tmp, manifestPath);
}

// ---------------------------------------------------------------------------
// Section 1 — metaproperties (the taxonomy tree; ETL maps option IDs via this)
// ---------------------------------------------------------------------------

async function exportMetaproperties({ apiGet, outDir }) {
  const { text } = await apiGet('/api/v4/metaproperties/?options=1&count=1');
  await fsp.writeFile(path.join(outDir, 'metaproperties.json'), text);
  log('metaproperties.json written (raw taxonomy tree)');
}

// ---------------------------------------------------------------------------
// Section 2 — media (every raw asset object, all pages)
// ---------------------------------------------------------------------------

async function exportMedia({ apiGet, outDir }) {
  const writer = openJsonlWriter(path.join(outDir, 'media.jsonl'));
  let total = 0;
  let expected = null;

  try {
    for (let page = 1; page <= MAX_PAGES; page++) {
      const { json } = await apiGet(
        `/api/v4/media/?limit=${MEDIA_PAGE_LIMIT}&page=${page}&total=1&versions=1`,
      );
      // With total=1 Bynder wraps the page: { media: [...], total: { count } }.
      const items = Array.isArray(json) ? json : (json.media ?? []);
      expected ??= json?.total?.count ?? null;

      for (const item of items) await writer.write(item);
      total += items.length;
      log(`media page ${page}: ${items.length} assets (${total}${expected ? ` of ~${expected}` : ''})`);

      if (items.length < MEDIA_PAGE_LIMIT) break; // short page = last page
    }
  } finally {
    await writer.close();
  }

  log(`media.jsonl written: ${total} raw asset objects`);
  return total;
}

// ---------------------------------------------------------------------------
// Section 3 — originals (streamed binaries + sha256 sidecars, resumable)
// ---------------------------------------------------------------------------

/** Stream a presigned URL to disk via a .part file; verify length; hash on the fly. */
async function downloadToFile(url, destPath) {
  const res = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!res.ok || !res.body) {
    throw new Error(`download HTTP ${res.status}`);
  }
  const expectedBytes = res.headers.get('content-length')
    ? Number(res.headers.get('content-length'))
    : null;

  const hash = createHash('sha256');
  let bytes = 0;
  const meter = new Transform({
    transform(chunk, _enc, cb) {
      hash.update(chunk);
      bytes += chunk.length;
      cb(null, chunk);
    },
  });

  const partPath = `${destPath}.part`;
  try {
    await pipeline(Readable.fromWeb(res.body), meter, createWriteStream(partPath));
    if (expectedBytes !== null && bytes !== expectedBytes) {
      throw new Error(`content-length mismatch: expected ${expectedBytes}, got ${bytes}`);
    }
    await fsp.rename(partPath, destPath);
  } catch (err) {
    await fsp.rm(partPath, { force: true });
    throw err;
  }
  return { bytes, sha256: hash.digest('hex') };
}

async function exportOriginals({ apiGet, outDir, manifest, manifestPath, concurrency }) {
  const mediaPath = path.join(outDir, 'media.jsonl');
  if (!existsSync(mediaPath)) {
    throw new Error(
      'originals requires media.jsonl — run the media section first ' +
      '(default run order does this; with --only, add "--only media").',
    );
  }

  // Slim work list: id + naming hints only (12k full objects need not stay in memory).
  const assets = [];
  await eachJsonlLine(mediaPath, (m) => {
    assets.push({ id: m.id, name: m.name, fileName: m.fileName, extension: m.extension });
  });

  const pending = assets.filter((a) => !manifest.originals[a.id]?.done);
  log(`originals: ${assets.length} assets total, ${assets.length - pending.length} already done, ${pending.length} to download`);
  if (pending.length === 0) return { failed: [] };

  let completedSinceFlush = 0;
  let completed = 0;
  const failed = [];

  const downloadOne = async (asset) => {
    // Fresh presigned URL per attempt — they expire, and a stale URL is the
    // most common mid-download failure on multi-GB video files.
    let lastErr;
    for (let attempt = 1; attempt <= DOWNLOAD_TRIES; attempt++) {
      try {
        const { json } = await apiGet(`/api/v4/media/${asset.id}/download`);
        const presigned = json?.s3_file;
        if (!presigned) throw new Error(`no s3_file in download response: ${JSON.stringify(json).slice(0, 200)}`);

        const fileName = originalFileName(asset, presigned);
        const assetDir = path.join(outDir, 'originals', sanitizeFileName(asset.id));
        await fsp.mkdir(assetDir, { recursive: true });
        const destPath = path.join(assetDir, fileName);

        const { bytes, sha256 } = await downloadToFile(presigned, destPath);
        await fsp.writeFile(`${destPath}.sha256`, `${sha256}  ${fileName}\n`);

        manifest.originals[asset.id] = {
          done: true,
          bytes,
          sha256,
          file: path.posix.join('originals', sanitizeFileName(asset.id), fileName),
          at: new Date().toISOString(),
        };
        return;
      } catch (err) {
        if (err instanceof AuthError) throw err; // token problem: abort everything
        lastErr = err;
        if (attempt < DOWNLOAD_TRIES) {
          warn(`asset ${asset.id} attempt ${attempt}/${DOWNLOAD_TRIES} failed (${err.message}); retrying`);
          await sleep(2000 * 4 ** (attempt - 1));
        }
      }
    }
    throw lastErr;
  };

  // Fixed-size worker pool over the pending list.
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, pending.length) }, async () => {
    for (;;) {
      const idx = cursor++;
      if (idx >= pending.length) return;
      const asset = pending[idx];
      try {
        await downloadOne(asset);
        completed++;
        completedSinceFlush++;
        if (completedSinceFlush >= MANIFEST_FLUSH_EVERY) {
          completedSinceFlush = 0;
          await saveManifest(manifestPath, manifest);
          log(`originals progress: ${completed}/${pending.length} this run (manifest flushed)`);
        }
      } catch (err) {
        if (err instanceof AuthError) throw err;
        failed.push({ id: asset.id, error: err.message });
        warn(`asset ${asset.id} FAILED permanently: ${err.message}`);
      }
    }
  });
  await Promise.all(workers);
  await saveManifest(manifestPath, manifest);

  log(`originals: ${completed} downloaded this run, ${failed.length} failed (re-run to retry failures)`);
  return { failed };
}

// ---------------------------------------------------------------------------
// Section 4 — collections + per-collection membership
// ---------------------------------------------------------------------------

async function exportCollections({ apiGet, outDir }) {
  const collections = [];
  const writer = openJsonlWriter(path.join(outDir, 'collections.jsonl'));
  try {
    for (let page = 1; page <= MAX_PAGES; page++) {
      const { json } = await apiGet(`/api/v4/collections/?limit=${COLLECTIONS_PAGE_LIMIT}&page=${page}`);
      const items = Array.isArray(json) ? json : (json.collections ?? []);
      for (const item of items) {
        await writer.write(item);
        collections.push(item);
      }
      log(`collections page ${page}: ${items.length} (running total ${collections.length})`);
      if (items.length < COLLECTIONS_PAGE_LIMIT) break;
    }
  } finally {
    await writer.close();
  }

  // Membership: raw response per collection, keyed so the ETL can join it back.
  const memberWriter = openJsonlWriter(path.join(outDir, 'collection_media.jsonl'));
  try {
    for (const [i, coll] of collections.entries()) {
      const { json } = await apiGet(`/api/v4/collections/${coll.id}/media`);
      await memberWriter.write({
        collectionId: coll.id,
        fetchedAt: new Date().toISOString(),
        media: json, // raw — typically an array of media IDs
      });
      if ((i + 1) % 50 === 0 || i + 1 === collections.length) {
        log(`collection membership: ${i + 1}/${collections.length}`);
      }
    }
  } finally {
    await memberWriter.close();
  }

  log(`collections.jsonl (${collections.length}) + collection_media.jsonl written`);
  return collections.length;
}

// ---------------------------------------------------------------------------
// Section 5 — tags
// ---------------------------------------------------------------------------

async function exportTags({ apiGet, outDir }) {
  const writer = openJsonlWriter(path.join(outDir, 'tags.jsonl'));
  let total = 0;
  try {
    for (let page = 1; page <= MAX_PAGES; page++) {
      const { json } = await apiGet(`/api/v4/tags/?limit=${TAGS_PAGE_LIMIT}&page=${page}`);
      const items = Array.isArray(json) ? json : (json.tags ?? []);
      for (const item of items) await writer.write(item);
      total += items.length;
      log(`tags page ${page}: ${items.length}`);
      if (items.length < TAGS_PAGE_LIMIT) break;
    }
  } finally {
    await writer.close();
  }
  log(`tags.jsonl written: ${total} tags`);
}

// ---------------------------------------------------------------------------
// Reconciliation report (PLAN.md gate numbers; drift = WARN, never FAIL)
// ---------------------------------------------------------------------------

/** Histogram helper tolerant of scalar-or-array metaproperty values. */
function bump(map, value) {
  for (const v of Array.isArray(value) ? value : [value]) {
    const key = String(v);
    map.set(key, (map.get(key) ?? 0) + 1);
  }
}

async function buildReport({ outDir }) {
  const checks = [];
  const check = (name, expected, actual, note) => {
    const status = actual === null ? 'SKIPPED' : actual === expected ? 'OK' : 'WARN';
    checks.push({ name, expected, actual, delta: actual === null ? null : actual - expected, status, ...(note ? { note } : {}) });
  };

  let mediaTotal = null;
  const extHist = new Map();
  const propHists = new Map(); // property_* key -> Map(value -> count)

  const mediaPath = path.join(outDir, 'media.jsonl');
  if (existsSync(mediaPath)) {
    mediaTotal = 0;
    await eachJsonlLine(mediaPath, (m) => {
      mediaTotal++;
      const ext = Array.isArray(m.extension) ? m.extension[0] : m.extension;
      if (ext) bump(extHist, String(ext).toLowerCase());
      for (const [key, value] of Object.entries(m)) {
        if (!key.startsWith('property_') || value == null) continue;
        if (!propHists.has(key)) propHists.set(key, new Map());
        bump(propHists.get(key), value);
      }
    });
  }

  // Locate the Asset Type and Year metaproperties without hard-coding Bynder's
  // internal names: prefer a name match, fall back to a value signature.
  const findProp = (namePattern, valueProbe) => {
    for (const key of propHists.keys()) if (namePattern.test(key)) return key;
    for (const [key, hist] of propHists) if (valueProbe(hist)) return key;
    return null;
  };
  const assetTypeKey = mediaTotal === null ? null
    : findProp(/property_asset.?type$/i, (h) => h.has('Photography'));
  const yearKey = mediaTotal === null ? null
    : findProp(/property_year/i, (h) => h.has('2025') && [...h.keys()].every((k) => /^\d{4}$/.test(k)));

  check('total media objects exported', AUDIT.totalMedia, mediaTotal);
  check(
    'Asset Type = Photography', AUDIT.photographyAssets,
    assetTypeKey ? (propHists.get(assetTypeKey).get('Photography') ?? 0) : null,
    assetTypeKey ? `via ${assetTypeKey}` : 'asset-type metaproperty not located in media objects',
  );
  check(
    'extension = JPEG (jpg + jpeg)', AUDIT.jpegAssets,
    mediaTotal === null ? null : (extHist.get('jpg') ?? 0) + (extHist.get('jpeg') ?? 0),
  );
  check(
    'Year = 2025', AUDIT.year2025Assets,
    yearKey ? (propHists.get(yearKey).get('2025') ?? 0) : null,
    yearKey ? `via ${yearKey}` : 'year metaproperty not located in media objects',
  );

  let collectionsTotal = null;
  let collectionsPublished = null;
  const collectionsPath = path.join(outDir, 'collections.jsonl');
  if (existsSync(collectionsPath)) {
    collectionsTotal = 0;
    collectionsPublished = 0;
    await eachJsonlLine(collectionsPath, (c) => {
      collectionsTotal++;
      if (c.isPublic ?? c.is_public ?? c.published) collectionsPublished++;
    });
  }
  check('collections total', AUDIT.collectionsTotal, collectionsTotal);
  check('collections published', AUDIT.collectionsPublished, collectionsPublished);

  const toObject = (map) =>
    Object.fromEntries([...map.entries()].sort((a, b) => b[1] - a[1]));

  return {
    generatedAt: new Date().toISOString(),
    note: 'Expected values are the 2026-08-10 audit numbers from docs/PLAN.md Part 1. '
      + 'The portal is live and growing, so small positive drift is normal: WARN means '
      + 'investigate, not necessarily failure. Large or negative deltas mean the export is incomplete.',
    checks,
    extensionHistogram: toObject(extHist),
    assetTypeHistogram: assetTypeKey ? { property: assetTypeKey, values: toObject(propHists.get(assetTypeKey)) } : null,
    yearHistogram: yearKey ? { property: yearKey, values: toObject(propHists.get(yearKey)) } : null,
  };
}

function printReport(report) {
  console.log('\n================ RECONCILIATION REPORT ================');
  for (const c of report.checks) {
    const line = `${c.status.padEnd(7)} ${c.name}: expected ${c.expected}, got ${c.actual ?? 'n/a'}`
      + (c.delta ? ` (delta ${c.delta > 0 ? '+' : ''}${c.delta})` : '')
      + (c.note ? `  [${c.note}]` : '');
    if (c.status === 'WARN') console.warn(`!! ${line}`);
    else console.log(`   ${line}`);
  }
  const warns = report.checks.filter((c) => c.status === 'WARN').length;
  if (warns > 0) {
    console.warn(`\n!! ${warns} check(s) deviate from the audit numbers. The portal may have`);
    console.warn('!! drifted since 2026-08-10 — verify against live Bynder counts before');
    console.warn('!! treating this export as the reconciliation-gate baseline (PLAN.md Part 4).');
  } else {
    console.log('\nAll reconciliation checks match the audit numbers exactly.');
  }
  console.log('=======================================================\n');
}

// ---------------------------------------------------------------------------
// CLI + main
// ---------------------------------------------------------------------------

const USAGE = `Step-0 raw Bynder exporter (docs/PLAN.md Part 4)

Usage: node bynder-export.mjs --out <dir> [options]

Options:
  --out <dir>          Output directory (required). Point at a big disk for originals.
  --skip-originals     Metadata only — skip the 0.3-1 TB original downloads.
  --only <section>     Run only the named section(s); repeatable and/or comma-
                       separated. Sections: ${SECTIONS.join(' | ')}
  --concurrency <n>    Parallel original downloads (default 4).
  -h, --help           Show this help.

Environment:
  BYNDER_BASE          Portal base URL (default https://brand.kpsworld.com)
  BYNDER_TOKEN         Permanent API token (scopes: assets:read, collections:read,
                       meta.assetbank:read) — required.`;

function parseCli(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      out: { type: 'string' },
      'skip-originals': { type: 'boolean', default: false },
      only: { type: 'string', multiple: true },
      concurrency: { type: 'string', default: '4' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  if (values.help) {
    console.log(USAGE);
    process.exit(0);
  }
  if (!values.out) {
    console.error('ERROR: --out <dir> is required.\n');
    console.error(USAGE);
    process.exit(2);
  }

  const concurrency = Number.parseInt(values.concurrency, 10);
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    console.error(`ERROR: --concurrency must be a positive integer, got "${values.concurrency}"`);
    process.exit(2);
  }

  const only = (values.only ?? []).flatMap((v) => v.split(',')).map((s) => s.trim()).filter(Boolean);
  for (const section of only) {
    if (!SECTIONS.includes(section)) {
      console.error(`ERROR: unknown --only section "${section}". Valid: ${SECTIONS.join(', ')}`);
      process.exit(2);
    }
  }
  if (only.includes('originals') && values['skip-originals']) {
    console.error('ERROR: --only originals contradicts --skip-originals.');
    process.exit(2);
  }

  // Canonical order matters: originals depends on media.jsonl existing.
  let sections = only.length > 0 ? SECTIONS.filter((s) => only.includes(s)) : [...SECTIONS];
  if (values['skip-originals']) sections = sections.filter((s) => s !== 'originals');

  return { outDir: path.resolve(values.out), sections, concurrency };
}

async function main() {
  const { outDir, sections, concurrency } = parseCli(process.argv.slice(2));

  const base = (process.env.BYNDER_BASE ?? 'https://brand.kpsworld.com').replace(/\/+$/, '');
  const token = process.env.BYNDER_TOKEN;
  if (!token) {
    console.error('ERROR: BYNDER_TOKEN is not set. See .env.example — a permanent token with');
    console.error('scopes assets:read, collections:read, meta.assetbank:read is required.');
    process.exit(2);
  }

  await fsp.mkdir(outDir, { recursive: true });
  const manifestPath = path.join(outDir, 'manifest.json');
  const manifest = await loadManifest(manifestPath);
  const apiGet = createApiClient({ base, token }); // owns the shared token bucket

  log(`Export to ${outDir} from ${base}`);
  log(`Sections this run: ${sections.join(', ')} (concurrency ${concurrency} for originals)`);

  let originalsFailed = [];
  try {
    for (const section of sections) {
      // "originals" tracks per-asset state, never a blanket done flag: a re-run
      // must always re-check for assets that failed or were added since.
      if (section !== 'originals' && manifest.sections[section]?.done) {
        log(`section ${section}: already done (manifest) — skipping`);
        continue;
      }

      log(`--- section: ${section} ---`);
      switch (section) {
        case 'metaproperties':
          await exportMetaproperties({ apiGet, outDir });
          manifest.sections.metaproperties = { done: true, at: new Date().toISOString() };
          break;
        case 'media': {
          const count = await exportMedia({ apiGet, outDir });
          manifest.sections.media = { done: true, at: new Date().toISOString(), count };
          break;
        }
        case 'originals': {
          const { failed } = await exportOriginals({ apiGet, outDir, manifest, manifestPath, concurrency });
          originalsFailed = failed;
          break;
        }
        case 'collections': {
          const count = await exportCollections({ apiGet, outDir });
          manifest.sections.collections = { done: true, at: new Date().toISOString(), count };
          break;
        }
        case 'tags':
          await exportTags({ apiGet, outDir });
          manifest.sections.tags = { done: true, at: new Date().toISOString() };
          break;
      }
      await saveManifest(manifestPath, manifest);
    }
  } catch (err) {
    await saveManifest(manifestPath, manifest); // never lose progress on a crash
    if (err instanceof AuthError) {
      console.error(err.message);
      process.exit(2);
    }
    throw err;
  }

  // Reconciliation runs on whatever has been exported so far; sections that
  // have not run yet show as SKIPPED rather than blocking the report.
  const report = await buildReport({ outDir });
  await fsp.writeFile(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));
  printReport(report);
  log(`report.json written to ${outDir}`);

  if (originalsFailed.length > 0) {
    warn(`${originalsFailed.length} original(s) failed to download — re-run the same command to retry just those:`);
    for (const f of originalsFailed.slice(0, 20)) warn(`  ${f.id}: ${f.error}`);
    if (originalsFailed.length > 20) warn(`  ... and ${originalsFailed.length - 20} more (see manifest.json for what IS done)`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(`FATAL: ${err.stack ?? err}`);
  process.exit(1);
});
