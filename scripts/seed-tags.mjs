/**
 * seed-tags.mjs — deterministic, plausible tags for the local test assets
 * (Task A1: the Tags facet's data source).
 *
 * Every active asset gets a tag set derived purely from what it already is:
 *   - its company ("kps" / "mart");
 *   - its location, slugified ("dubai", "abu-dhabi", …);
 *   - 1–2 picks from a curated vocabulary pool mapped from its Sub-Type
 *     (office · reception · meeting-room · workstations · branding · logo ·
 *      template · event · people), chosen by a hash of the asset title so
 *     re-runs always pick the same tags for the same asset.
 *
 * Idempotent: tags upsert on their unique name; asset_tags inserts are
 * ON CONFLICT DO NOTHING; the assignment is a pure function of the asset row.
 * Also rewrites assets.search_meta (the weight-B denormalised text: project
 * name + tag labels — schema.ts contract: application code rewrites it
 * whenever tags change), which regenerates search_tsv automatically.
 *
 * Usage:  node scripts/seed-tags.mjs
 * Requires: DB up (npm run db:up), migrated, seeded, assets ingested.
 */

import crypto from "node:crypto";

import { asc, eq, inArray } from "drizzle-orm";
import {
  createDb,
  assetSubtypes,
  assetTags,
  assets,
  locations,
  projects,
  tags,
} from "@kps-dam/core/db";

import { loadEnv } from "./lib/env.mjs";

loadEnv();

/* ----------------------- vocabulary + assignment -------------------------- */

/** Curated vocab pools per Sub-Type label (subset of the task's vocabulary). */
const VOCAB_BY_SUBTYPE = {
  "Project Photography": ["office", "reception", "meeting-room", "workstations"],
  "Event Photography": ["event", "people"],
  "KPS Event": ["event", "people"],
  "Mart Event": ["event", "people"],
  "Staff Photography": ["people"],
  "Site Staff Photography": ["people"],
  "Corporate Logo": ["logo", "branding"],
  "Brand Color": ["branding"],
  "Brand Device": ["branding", "logo"],
  "Brand Guideline": ["branding", "template"],
  "Digital Artwork": ["branding"],
  "Digital Banner": ["branding", "template"],
  "Print Artwork": ["branding", "template"],
  Letterhead: ["template", "branding"],
  Font: ["template", "branding"],
  Brochure: ["template", "branding"],
  "Corporate Video": ["branding", "event"],
  "Horizontal Screen": ["branding"],
  "Vertical Screen": ["branding"],
  "Sound Clip": ["branding"],
};

/** Lower-case, spaces → hyphens (tags.name contract: lower-cased, trimmed). */
const slug = (s) => s.trim().toLowerCase().replace(/\s+/g, "-");

/** Deterministic tag set for one asset row (+ its lookups). */
function tagsForAsset(asset, subtypeLabel, locationName) {
  const out = new Set();
  out.add(asset.company); // "kps" | "mart" — enum values are already slugs
  if (locationName) out.add(slug(locationName));

  const pool = VOCAB_BY_SUBTYPE[subtypeLabel] ?? [];
  if (pool.length > 0) {
    const hash = crypto.createHash("md5").update(asset.title).digest();
    const pickCount = Math.min(pool.length, 1 + (hash[0] % 2)); // 1–2 picks
    const start = hash[1] % pool.length;
    for (let i = 0; i < pickCount; i++) {
      out.add(pool[(start + i) % pool.length]);
    }
  }
  return [...out];
}

/* ------------------------------- main ------------------------------------ */

async function main() {
  const db = createDb(); // DB_POOL_MAX=1 contract governs pool size locally

  try {
    const [subtypeRows, locationRows, projectRows] = [
      await db.select().from(assetSubtypes),
      await db.select().from(locations),
      await db.select().from(projects),
    ];
    const subtypeById = new Map(subtypeRows.map((r) => [r.id, r.label]));
    const locationById = new Map(locationRows.map((r) => [r.id, r.name]));
    const projectById = new Map(projectRows.map((r) => [r.id, r.name]));

    const assetRows = await db
      .select({
        id: assets.id,
        title: assets.title,
        company: assets.company,
        subtypeId: assets.subtypeId,
        locationId: assets.locationId,
        projectId: assets.projectId,
        searchMeta: assets.searchMeta,
      })
      .from(assets)
      .where(eq(assets.status, "active"))
      .orderBy(asc(assets.title));

    if (assetRows.length === 0) {
      console.log("No active assets — run `npm run ingest` first.");
      return;
    }

    /* ---- compute the deterministic assignment ---------------------------- */
    const namesByAsset = new Map();
    const allNames = new Set();
    for (const asset of assetRows) {
      const names = tagsForAsset(
        asset,
        asset.subtypeId ? subtypeById.get(asset.subtypeId) : undefined,
        asset.locationId ? locationById.get(asset.locationId) : undefined,
      );
      namesByAsset.set(asset.id, names);
      for (const n of names) allNames.add(n);
    }

    /* ---- upsert tags (unique on name) ------------------------------------ */
    const nameList = [...allNames].sort();
    const insertedTags = await db
      .insert(tags)
      .values(nameList.map((name) => ({ name })))
      .onConflictDoNothing({ target: tags.name })
      .returning({ id: tags.id });

    const tagRows = await db
      .select({ id: tags.id, name: tags.name })
      .from(tags)
      .where(inArray(tags.name, nameList));
    const tagIdByName = new Map(tagRows.map((r) => [r.name, r.id]));

    /* ---- asset_tags links (PK conflict = already linked) ------------------ */
    const linkValues = [];
    for (const [assetId, names] of namesByAsset) {
      for (const name of names) {
        const tagId = tagIdByName.get(name);
        if (tagId) linkValues.push({ assetId, tagId });
      }
    }
    const insertedLinks = await db
      .insert(assetTags)
      .values(linkValues)
      .onConflictDoNothing()
      .returning({ assetId: assetTags.assetId });

    /* ---- rewrite search_meta (project + tags, weight B) ------------------- */
    let metaUpdated = 0;
    for (const asset of assetRows) {
      const projectName = asset.projectId ? projectById.get(asset.projectId) : undefined;
      const parts = [projectName, ...namesByAsset.get(asset.id)].filter(Boolean);
      const meta = parts.length > 0 ? parts.join(" ") : null;
      if (meta !== asset.searchMeta) {
        await db
          .update(assets)
          .set({ searchMeta: meta, updatedAt: new Date() })
          .where(eq(assets.id, asset.id));
        metaUpdated++;
      }
    }

    console.log(
      `Done: ${insertedTags.length} new tag(s) (${nameList.length} in vocabulary), ` +
        `${insertedLinks.length} new asset_tags link(s) (${linkValues.length} assignments ` +
        `across ${assetRows.length} assets), ${metaUpdated} search_meta rewrite(s).`,
    );
  } finally {
    await db.$client.end();
  }
}

main().catch((err) => {
  console.error(`Tag seed failed: ${err.message}`);
  console.error(
    "Is the database up, migrated and seeded?  npm run db:up && npm run db:migrate && npm run seed",
  );
  process.exitCode = 1;
});
