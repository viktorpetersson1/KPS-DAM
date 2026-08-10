/**
 * ingest.mjs — ingest a folder of images into the local DAM: assets rows,
 * local-disk storage (originals + sharp-generated renditions), and
 * asset_renditions rows. The local-first stand-in for the real upload +
 * worker pipeline (apps/worker), matching its rendition specs exactly.
 *
 * Usage:  npm run ingest -- <folder> [--company kps|mart]
 *   e.g.  npm run ingest -- ./test-assets
 *
 * Behaviour:
 *   - image files only (jpg/jpeg/png/webp/gif/tif/tiff/avif/bmp)
 *   - title = filename stem; RESUMABLE: files whose title already exists as
 *     an assets row are skipped, so re-runs only pick up new files
 *   - company: --company wins; else inferred from a kps-/mart- filename
 *     prefix (our test assets); else alternates per file
 *   - taxonomy spread: subtype (photography for photos, graphic for PNGs),
 *     project/campaign/location assigned round-robin from the seeded rows so
 *     the facet bar shows believable counts — graphics get no project (brand
 *     assets aren't project work), photography gets a campaign on every 2nd
 *   - renditions per worker specs: thumb 480 WebP q78 · preview 1200 WebP
 *     q80 · large 2048 JPEG q85, fit-inside, never enlarging
 *   - storage layout per .env.example: originals/{assetId}/{filename} +
 *     derivatives/{assetId}/{kind}.{ext} under STORAGE_ROOT
 *   - derive_status = 'done' (renditions are made inline, no queue locally)
 *
 * Requires: npm run db:up && npm run db:migrate && npm run seed
 */

import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";

import sharp from "sharp";
import { asc, eq } from "drizzle-orm";
import {
  createDb,
  assetRenditions,
  assetSubtypes,
  assets,
  campaigns,
  locations,
  projects,
  users,
} from "@kps-dam/core/db";

import { loadEnv } from "./lib/env.mjs";
import { copyIntoStorage, derivativeKey, originalKey, preparePathForKey } from "./lib/storage.mjs";
import { devAdmin } from "./lib/taxonomy.mjs";

loadEnv();

/* ----------------------------- constants --------------------------------- */

const IMAGE_EXTENSIONS = new Set([
  ".jpg", ".jpeg", ".png", ".webp", ".gif", ".tif", ".tiff", ".avif", ".bmp",
]);

/** Mirrors IMAGE_RENDITION_SPECS in apps/worker/src/pipeline.ts. */
const RENDITION_SPECS = [
  { kind: "thumb", maxEdge: 480, format: "webp", mime: "image/webp", quality: 78, filename: "thumb.webp" },
  { kind: "preview", maxEdge: 1200, format: "webp", mime: "image/webp", quality: 80, filename: "preview.webp" },
  { kind: "large", maxEdge: 2048, format: "jpeg", mime: "image/jpeg", quality: 85, filename: "large.jpg" },
];

const MIME_BY_FORMAT = {
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  tiff: "image/tiff",
  avif: "image/avif",
  svg: "image/svg+xml",
  heif: "image/heic",
};

/* ----------------------------- helpers ----------------------------------- */

/** nanoid-style unguessable public id (64-char URL-safe alphabet, 21 chars). */
const PUBLIC_ID_ALPHABET =
  "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ_-";
function makePublicId(size = 21) {
  const bytes = crypto.randomBytes(size);
  let id = "";
  for (let i = 0; i < size; i++) id += PUBLIC_ID_ALPHABET[bytes[i] & 63];
  return id;
}

/** EXIF orientations 5-8 transpose the image: reported w/h swap. */
function orientedDimensions(width, height, orientation) {
  return orientation !== undefined && orientation >= 5
    ? { width: height, height: width }
    : { width, height };
}

const toHex = (v) =>
  Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0");

/** Round-robin cursor over an array (empty array → always null). */
function roundRobin(rows) {
  let i = 0;
  return () => (rows.length === 0 ? null : rows[i++ % rows.length]);
}

function inferCompany(stem, index, companyArg) {
  if (companyArg) return companyArg;
  const lower = stem.toLowerCase();
  if (lower.startsWith("kps")) return "kps";
  if (lower.startsWith("mart")) return "mart";
  return index % 2 === 0 ? "kps" : "mart";
}

/* ------------------------------- main ------------------------------------ */

async function main() {
  const { values, positionals } = parseArgs({
    options: { company: { type: "string" } },
    allowPositionals: true,
  });

  const folder = positionals[0];
  if (!folder) {
    console.error("usage: node scripts/ingest.mjs <folder> [--company kps|mart]");
    process.exit(2);
  }
  if (values.company !== undefined && !["kps", "mart"].includes(values.company)) {
    console.error(`--company must be "kps" or "mart", got "${values.company}"`);
    process.exit(2);
  }

  const folderAbs = path.resolve(process.cwd(), folder);
  const entries = await fs.readdir(folderAbs, { withFileTypes: true });
  const files = entries
    .filter((e) => e.isFile() && IMAGE_EXTENSIONS.has(path.extname(e.name).toLowerCase()))
    .map((e) => e.name)
    .sort();

  if (files.length === 0) {
    console.log(`No image files found in ${folderAbs} — nothing to do.`);
    return;
  }

  const db = createDb({ max: 2 });
  try {
    /* ---- load seeded taxonomy + dev admin -------------------------------- */
    const subtypeRows = await db
      .select()
      .from(assetSubtypes)
      .orderBy(asc(assetSubtypes.sortOrder));
    if (subtypeRows.length === 0) {
      throw new Error("asset_subtypes is empty — run `npm run seed` first.");
    }
    const projectRows = await db.select().from(projects).orderBy(asc(projects.name));
    const campaignRows = await db.select().from(campaigns).orderBy(asc(campaigns.name));
    const locationRows = await db.select().from(locations).orderBy(asc(locations.name));

    const adminEmail = devAdmin().email;
    let [uploader] = await db.select().from(users).where(eq(users.email, adminEmail));
    if (!uploader) {
      [uploader] = await db.select().from(users).where(eq(users.role, "admin"));
    }
    if (!uploader) {
      throw new Error(`No admin user found (looked for ${adminEmail}) — run \`npm run seed\` first.`);
    }

    /* ---- resumability: skip titles that already exist -------------------- */
    const existingTitles = new Set(
      (await db.select({ title: assets.title }).from(assets)).map((r) => r.title),
    );

    /* ---- round-robin cursors per facet ----------------------------------- */
    const nextPhotoSubtype = roundRobin(subtypeRows.filter((s) => s.assetType === "photography"));
    const nextGraphicSubtype = roundRobin(subtypeRows.filter((s) => s.assetType === "graphic"));
    const nextProject = roundRobin(projectRows);
    const nextCampaign = roundRobin(campaignRows);
    const nextLocation = roundRobin(locationRows);

    let ingested = 0;
    let skipped = 0;
    let failed = 0;
    let photoCount = 0;

    for (let index = 0; index < files.length; index++) {
      const filename = files[index];
      const stem = path.parse(filename).name;

      if (existingTitles.has(stem)) {
        skipped++;
        console.log(`skip   ${filename} (title already ingested)`);
        continue;
      }

      try {
        const sourcePath = path.join(folderAbs, filename);
        const stat = await fs.stat(sourcePath);
        const meta = await sharp(sourcePath).metadata();
        const { width, height } = orientedDimensions(
          meta.width ?? 0,
          meta.height ?? 0,
          meta.orientation,
        );
        const mime =
          MIME_BY_FORMAT[meta.format] ??
          MIME_BY_FORMAT[path.extname(filename).slice(1).toLowerCase()] ??
          "application/octet-stream";

        /* ---- taxonomy assignment ---------------------------------------- */
        const isGraphic = meta.format === "png";
        const subtype = isGraphic ? nextGraphicSubtype() : nextPhotoSubtype();
        const company = inferCompany(stem, index, values.company);
        const project = isGraphic ? null : nextProject();
        const campaign = isGraphic ? null : photoCount % 2 === 0 ? nextCampaign() : null;
        const location = nextLocation();
        if (!isGraphic) photoCount++;

        /* ---- storage: original + renditions ------------------------------ */
        const assetId = crypto.randomUUID();
        const origKey = originalKey(assetId, filename);
        await copyIntoStorage(sourcePath, origKey);

        const renditionRows = [];
        for (const spec of RENDITION_SPECS) {
          const key = derivativeKey(assetId, spec.filename);
          const destPath = await preparePathForKey(key);
          let chain = sharp(sourcePath)
            .rotate() // apply EXIF orientation
            .resize({
              width: spec.maxEdge,
              height: spec.maxEdge,
              fit: "inside",
              withoutEnlargement: true,
            });
          chain =
            spec.format === "webp"
              ? chain.webp({ quality: spec.quality })
              : chain.jpeg({ quality: spec.quality, mozjpeg: true });
          const info = await chain.toFile(destPath);
          renditionRows.push({
            assetId,
            kind: spec.kind,
            s3Key: key,
            mime: spec.mime,
            bytes: info.size,
            width: info.width,
            height: info.height,
          });
        }

        /* ---- dominant color (believable color facet) --------------------- */
        const stats = await sharp(sourcePath).stats();
        const dominantColors = [
          `#${toHex(stats.dominant.r)}${toHex(stats.dominant.g)}${toHex(stats.dominant.b)}`,
        ];

        /* ---- DB rows (asset + renditions atomically) ---------------------- */
        await db.transaction(async (tx) => {
          await tx.insert(assets).values({
            id: assetId,
            publicId: makePublicId(),
            company,
            assetType: subtype.assetType,
            subtypeId: subtype.id,
            projectId: project?.id ?? null,
            campaignId: campaign?.id ?? null,
            locationId: location?.id ?? null,
            year: new Date().getFullYear(),
            status: "active",
            title: stem,
            description: `Seeded test asset — ${subtype.label}${location ? `, ${location.name}` : ""}.`,
            originalFilename: filename,
            originalKey: origKey,
            mime,
            bytes: stat.size,
            width,
            height,
            dominantColors,
            deriveStatus: "done",
            searchMeta: project?.name ?? null,
            uploadedBy: uploader.id,
          });
          await tx.insert(assetRenditions).values(renditionRows);
        });

        existingTitles.add(stem);
        ingested++;
        console.log(
          `ingest ${filename} → ${company}/${subtype.label}` +
            `${project ? ` · ${project.name}` : ""}${location ? ` · ${location.name}` : ""}`,
        );
      } catch (err) {
        failed++;
        console.error(`FAIL   ${filename}: ${err.message}`);
      }
    }

    console.log(
      `Done: ${ingested} ingested, ${skipped} skipped (already present), ${failed} failed, ` +
        `${files.length} file(s) total.`,
    );
    if (failed > 0) process.exitCode = 1;
  } finally {
    await db.$client.end();
  }
}

main().catch((err) => {
  console.error(`Ingest failed: ${err.message}`);
  console.error(
    "Is the database up, migrated and seeded?  npm run db:up && npm run db:migrate && npm run seed",
  );
  process.exitCode = 1;
});
