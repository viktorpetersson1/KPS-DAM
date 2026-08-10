/**
 * ingest-manifest.mjs — ingest REAL assets downloaded from the live Bynder
 * portal, using the faithful metadata transcribed into a manifest.json rather
 * than the round-robin guesses scripts/ingest.mjs makes for synthetic files.
 *
 * Usage:  node scripts/ingest-manifest.mjs [manifestPath]
 *   default: ./test-assets-real/manifest.json
 *
 * Why a second ingest script: ingest.mjs is the generic "folder of images"
 * path (synthetic test data, invented taxonomy). This one is the fidelity
 * path — every asset carries the company / sub-type / project / campaign /
 * dates / uploader that the asset actually has in Bynder, so the facet bar,
 * counts and detail panel can be compared against the real portal side by side.
 *
 * Format handling (local dev has no poppler / LibreOffice / ffmpeg — those live
 * in the worker's Docker image, apps/worker/Dockerfile):
 *   - images (jpg/jpeg/png/webp)  → real derivatives via sharp, derive_status=done
 *   - pdf / pptx / ai / mp4       → original stored, badge placeholder thumb,
 *                                   derive_status=pending (the worker will do
 *                                   the real render at AWS time)
 *   - indd                        → original stored, badge placeholder thumb,
 *                                   derive_status=none — the KNOWN GAP from
 *                                   PLAN.md Part 2 (no open-source renderer)
 * Placeholder thumbs are visibly placeholders (format badge on a neutral card),
 * never a fake preview of content we could not actually render.
 *
 * Resumable: assets whose bynder_id already exists are skipped.
 */

import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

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

const RENDITION_SPECS = [
  { kind: "thumb", maxEdge: 480, format: "webp", mime: "image/webp", quality: 78, filename: "thumb.webp" },
  { kind: "preview", maxEdge: 1200, format: "webp", mime: "image/webp", quality: 80, filename: "preview.webp" },
  { kind: "large", maxEdge: 2048, format: "jpeg", mime: "image/jpeg", quality: 85, filename: "large.jpg" },
];

const MIME_BY_EXT = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".pdf": "application/pdf",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".ai": "application/postscript",
  ".indd": "application/x-indesign",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
};

const IMAGE_EXTS = new Set([".jpg", ".jpeg", ".png", ".webp"]);
/** Formats the worker CAN render once it runs (Docker image has the binaries). */
const WORKER_RENDERABLE = new Set([".pdf", ".pptx", ".ai", ".mp4", ".mov"]);

const PUBLIC_ID_ALPHABET =
  "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ_-";
function makePublicId(size = 21) {
  const bytes = crypto.randomBytes(size);
  let id = "";
  for (let i = 0; i < size; i++) id += PUBLIC_ID_ALPHABET[bytes[i] & 63];
  return id;
}

function orientedDimensions(width, height, orientation) {
  return orientation !== undefined && orientation >= 5
    ? { width: height, height: width }
    : { width, height };
}

const toHex = (v) =>
  Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0");

const escapeXml = (s) =>
  s.replace(/[<>&'"]/g, (c) =>
    ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c],
  );

/**
 * Neutral card carrying the format badge — an honest "no preview rendered
 * here" marker, in the portal's navy/white palette (docs/design-reference).
 */
async function placeholderThumb(destPath, { maxEdge, format, quality, label, title }) {
  const w = maxEdge;
  const h = Math.round((maxEdge * 2) / 3);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
    <rect width="100%" height="100%" fill="#EEF0F4"/>
    <rect x="0" y="${h - 4}" width="100%" height="4" fill="#212C40"/>
    <text x="50%" y="46%" text-anchor="middle" font-family="Segoe UI, Helvetica, Arial, sans-serif"
          font-size="${Math.round(w / 8)}" font-weight="600" fill="#212C40">${escapeXml(label)}</text>
    <text x="50%" y="62%" text-anchor="middle" font-family="Segoe UI, Helvetica, Arial, sans-serif"
          font-size="${Math.round(w / 22)}" fill="#5A6478">${escapeXml(title.slice(0, 34))}</text>
  </svg>`;
  let chain = sharp(Buffer.from(svg));
  chain = format === "webp" ? chain.webp({ quality }) : chain.jpeg({ quality });
  return chain.toFile(destPath);
}

/* ------------------------------- main ------------------------------------ */

async function main() {
  const manifestPath = path.resolve(
    process.cwd(),
    process.argv[2] ?? "./test-assets-real/manifest.json",
  );
  const manifestDir = path.dirname(manifestPath);
  const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
  const entries = manifest.assets ?? [];
  if (entries.length === 0) {
    console.log("Manifest has no assets — nothing to do.");
    return;
  }

  const db = createDb({ max: 2 });
  try {
    const subtypeRows = await db.select().from(assetSubtypes).orderBy(asc(assetSubtypes.sortOrder));
    if (subtypeRows.length === 0) throw new Error("asset_subtypes empty — run `npm run seed`.");
    const projectRows = await db.select().from(projects);
    const campaignRows = await db.select().from(campaigns);
    const locationRows = await db.select().from(locations);

    const subtypeByLabel = new Map(subtypeRows.map((r) => [r.label.toLowerCase(), r]));
    const projectByName = new Map(projectRows.map((r) => [r.name.toLowerCase(), r]));
    const campaignByName = new Map(campaignRows.map((r) => [r.name.toLowerCase(), r]));
    const locationByName = new Map(locationRows.map((r) => [r.name.toLowerCase(), r]));
    const dubai = locationByName.get("dubai") ?? locationRows[0] ?? null;

    const adminEmail = devAdmin().email;
    let [uploader] = await db.select().from(users).where(eq(users.email, adminEmail));
    if (!uploader) [uploader] = await db.select().from(users).where(eq(users.role, "admin"));
    if (!uploader) throw new Error("No admin user — run `npm run seed`.");

    const existingBynderIds = new Set(
      (await db.select({ b: assets.bynderId }).from(assets)).map((r) => r.b).filter(Boolean),
    );

    let ingested = 0, skipped = 0, failed = 0;

    for (const entry of entries) {
      const label = entry.title ?? entry.file;
      if (entry.bynderId && existingBynderIds.has(entry.bynderId)) {
        skipped++;
        console.log(`skip   ${label} (already ingested)`);
        continue;
      }

      try {
        const sourcePath = path.resolve(manifestDir, entry.file);
        const stat = await fs.stat(sourcePath);
        const filename = entry.originalFilename ?? path.basename(sourcePath);
        const ext = path.extname(sourcePath).toLowerCase();
        const mime = MIME_BY_EXT[ext] ?? "application/octet-stream";
        const isImage = IMAGE_EXTS.has(ext);

        /* ---- taxonomy: real values from the manifest --------------------- */
        const subtype =
          (entry.subtype && subtypeByLabel.get(entry.subtype.toLowerCase())) ?? null;
        if (!subtype) {
          throw new Error(
            `sub-type "${entry.subtype}" not seeded — add it to scripts/seed.mjs`,
          );
        }
        // Projects/campaigns named in the manifest may not be in the seed list
        // (the seed carries a representative 12). Create the real one so the
        // facet matches Bynder instead of silently dropping it.
        let project = null;
        if (entry.project) {
          project = projectByName.get(entry.project.toLowerCase()) ?? null;
          if (!project) {
            [project] = await db
              .insert(projects)
              .values({ name: entry.project })
              .onConflictDoNothing()
              .returning();
            if (!project) {
              [project] = await db
                .select()
                .from(projects)
                .where(eq(projects.name, entry.project));
            }
            if (project) projectByName.set(entry.project.toLowerCase(), project);
          }
        }
        const campaign = entry.campaign
          ? (campaignByName.get(entry.campaign.toLowerCase()) ?? null)
          : null;
        const location = entry.location
          ? (locationByName.get(entry.location.toLowerCase()) ?? dubai)
          : dubai;

        const assetType = entry.assetType ?? subtype.assetType;

        /* ---- storage: original ------------------------------------------- */
        const assetId = crypto.randomUUID();
        const origKey = originalKey(assetId, filename);
        await copyIntoStorage(sourcePath, origKey);

        /* ---- renditions --------------------------------------------------- */
        const renditionRows = [];
        let width = null, height = null, dominantColors = null;
        let deriveStatus = "done";

        if (isImage) {
          const meta = await sharp(sourcePath).metadata();
          ({ width, height } = orientedDimensions(meta.width ?? 0, meta.height ?? 0, meta.orientation));
          for (const spec of RENDITION_SPECS) {
            const key = derivativeKey(assetId, spec.filename);
            const destPath = await preparePathForKey(key);
            let chain = sharp(sourcePath)
              .rotate()
              .resize({ width: spec.maxEdge, height: spec.maxEdge, fit: "inside", withoutEnlargement: true });
            chain = spec.format === "webp"
              ? chain.webp({ quality: spec.quality })
              : chain.jpeg({ quality: spec.quality, mozjpeg: true });
            const info = await chain.toFile(destPath);
            renditionRows.push({
              assetId, kind: spec.kind, s3Key: key, mime: spec.mime,
              bytes: info.size, width: info.width, height: info.height,
            });
          }
          const stats = await sharp(sourcePath).stats();
          dominantColors = [`#${toHex(stats.dominant.r)}${toHex(stats.dominant.g)}${toHex(stats.dominant.b)}`];
        } else {
          // No poppler/LibreOffice/ffmpeg locally — badge placeholders only.
          deriveStatus = WORKER_RENDERABLE.has(ext) ? "pending" : "none";
          const badge = ext.replace(".", "").toUpperCase();
          for (const spec of RENDITION_SPECS.filter((s) => s.kind !== "large")) {
            const key = derivativeKey(assetId, spec.filename);
            const destPath = await preparePathForKey(key);
            const info = await placeholderThumb(destPath, {
              maxEdge: spec.maxEdge, format: spec.format, quality: spec.quality,
              label: badge, title: entry.title ?? filename,
            });
            renditionRows.push({
              assetId, kind: spec.kind, s3Key: key, mime: spec.mime,
              bytes: info.size, width: info.width, height: info.height,
            });
          }
        }

        /* ---- descriptive text -------------------------------------------- */
        const bits = [];
        if (entry.kpsAsset) bits.push(entry.kpsAsset);
        if (entry.martAsset) bits.push(entry.martAsset);
        if (entry.author) bits.push(`Created in ${entry.author}`);
        if (entry.notes) bits.push(entry.notes);
        const description = bits.join(" · ") || null;

        const publishedAt = entry.datePublished ? new Date(entry.datePublished) : null;

        await db.transaction(async (tx) => {
          await tx.insert(assets).values({
            id: assetId,
            bynderId: entry.bynderId ?? null,
            publicId: makePublicId(),
            company: entry.company,
            assetType,
            subtypeId: subtype.id,
            projectId: project?.id ?? null,
            campaignId: campaign?.id ?? null,
            locationId: location?.id ?? null,
            year: entry.year ?? (publishedAt ? publishedAt.getFullYear() : null),
            status: "active",
            title: entry.title,
            description,
            originalFilename: filename,
            originalKey: origKey,
            mime,
            bytes: stat.size,
            width,
            height,
            dominantColors,
            deriveStatus,
            searchMeta: [project?.name, entry.kpsAsset, entry.martAsset].filter(Boolean).join(" ") || null,
            uploadedBy: uploader.id,
            ...(publishedAt ? { uploadedAt: publishedAt } : {}),
          });
          if (renditionRows.length > 0) await tx.insert(assetRenditions).values(renditionRows);
        });

        if (entry.bynderId) existingBynderIds.add(entry.bynderId);
        ingested++;
        console.log(
          `ingest ${label} → ${entry.company}/${subtype.label}` +
            `${project ? ` · ${project.name}` : ""} · ${deriveStatus}`,
        );
      } catch (err) {
        failed++;
        console.error(`FAIL   ${label}: ${err.message}`);
      }
    }

    console.log(`Done: ${ingested} ingested, ${skipped} skipped, ${failed} failed.`);
    if (failed > 0) process.exitCode = 1;
  } finally {
    await db.$client.end();
  }
}

main().catch((err) => {
  console.error(`Ingest failed: ${err.message}`);
  process.exitCode = 1;
});
