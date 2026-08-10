/**
 * verify-web-libs.mts — node harness over apps/web's query + collection lib
 * functions, run directly against the dev database (NOT through HTTP).
 *
 *   npx tsx scripts/verify-web-libs.mts
 *
 * Covers:
 *   - the /media searchParams contract: display-label facet values
 *     (?subtype=Project+Photography, ?company=KPS, ?type=Photography,
 *     ?project=…, ?campaign=…, ?location=…, ?year=2024) resolve and filter,
 *     label and uuid forms return identical counts, unknown labels match 0;
 *   - createCollectionRecord (the exact insert path behind the
 *     "New collection" dialog's server action): happy path + validation.
 *
 * Uses tsx so the apps/web TypeScript sources load as-is. The web helpers
 * already run through withDbRetry, so PGlite single-connection contention
 * with a running dev server self-heals.
 */

import { eq } from "drizzle-orm";

import { assetSubtypes, closeDb, collections, getDb, users } from "@kps-dam/core/db";

import {
  queryAssetPage,
  queryFacetCounts,
  resolveAssetFilters,
} from "../apps/web/src/lib/assets/queries";
import { parseAssetSearchParams } from "../apps/web/src/lib/assets/search-params";
import { createCollectionRecord } from "../apps/web/src/lib/collections/queries";
import { loadEnv } from "./lib/env.mjs";

loadEnv();

let failures = 0;
function check(label: string, ok: boolean, detail = ""): void {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
}

async function countFor(sp: Record<string, string>): Promise<number> {
  const filters = await resolveAssetFilters(parseAssetSearchParams(sp));
  const page = await queryAssetPage(filters);
  return page.total;
}

async function main(): Promise<void> {
  const db = getDb();

  /* ---- baseline -------------------------------------------------------- */
  const all = await countFor({});
  console.log(`baseline: ${all} active assets`);
  check("baseline has assets", all > 0, `total=${all}`);

  /* ---- subtype by LABEL (the reported bug) ------------------------------
   * DB truth (verified by direct SQL): 8 assets carry subtype "Project
   * Photography" — the 2 real UBS photos (2P0A2927/2930-HDR) + 6 synthetic.
   * The synthetic ingest (scripts/ingest.mjs) assigns subtypes ROUND-ROBIN,
   * not from filenames, so "20 synthetic project photography" never existed;
   * the old bug simply dropped the filter and returned all 49.
   */
  const ppFilters = await resolveAssetFilters(
    parseAssetSearchParams({ subtype: "Project Photography" }),
  );
  const ppPage = await queryAssetPage(ppFilters);
  const bySubtypeLabel = ppPage.total;
  check(
    "?subtype=Project+Photography filters (DB truth: 8)",
    bySubtypeLabel === 8,
    `got ${bySubtypeLabel}`,
  );
  const titles = new Set(ppPage.items.map((i) => i.title));
  check(
    "result includes both real UBS photos",
    titles.has("2P0A2927-HDR") && titles.has("2P0A2930-HDR"),
    [...titles].slice(0, 8).join(", "),
  );

  const [ppRow] = await db
    .select({ id: assetSubtypes.id })
    .from(assetSubtypes)
    .where(eq(assetSubtypes.label, "Project Photography"))
    .limit(1);
  if (ppRow) {
    const bySubtypeUuid = await countFor({ subtype: ppRow.id });
    check(
      "subtype label and uuid forms agree",
      bySubtypeUuid === bySubtypeLabel,
      `uuid=${bySubtypeUuid} label=${bySubtypeLabel}`,
    );
  } else {
    check("subtype 'Project Photography' exists in taxonomy", false);
  }

  /* ---- every other dimension ------------------------------------------- */
  const byYear = await countFor({ year: "2024" });
  check("?year=2024 filters", byYear > 0 && byYear < all, `got ${byYear}`);

  const byCompanyEnum = await countFor({ company: "kps" });
  const byCompanyLabel = await countFor({ company: "KPS" });
  check(
    "?company=KPS (label) equals ?company=kps (enum)",
    byCompanyLabel === byCompanyEnum && byCompanyEnum > 0,
    `label=${byCompanyLabel} enum=${byCompanyEnum}`,
  );

  const byTypeEnum = await countFor({ type: "photography" });
  const byTypeLabel = await countFor({ type: "Photography" });
  check(
    "?type=Photography (label) equals ?type=photography (enum)",
    byTypeLabel === byTypeEnum && byTypeEnum > 0,
    `label=${byTypeLabel} enum=${byTypeEnum}`,
  );

  const byProject = await countFor({ project: "BlackRock" });
  check("?project=BlackRock filters (≤ baseline)", byProject < all, `got ${byProject}`);

  const byCampaign = await countFor({ campaign: "Expo 2020" });
  check("?campaign=Expo+2020 filters (≤ baseline)", byCampaign < all, `got ${byCampaign}`);

  const byLocation = await countFor({ location: "Dubai" });
  check("?location=Dubai filters (≤ baseline)", byLocation < all, `got ${byLocation}`);

  const byNonsense = await countFor({ subtype: "No Such Subtype" });
  check("unknown label matches 0 (not everything)", byNonsense === 0, `got ${byNonsense}`);

  const combined = await countFor({ subtype: "Project Photography", year: "2024" });
  check(
    "combined subtype+year narrows further",
    combined <= bySubtypeLabel,
    `got ${combined}`,
  );

  /* ---- facet counts survive label filters ------------------------------- */
  const facets = await queryFacetCounts(
    await resolveAssetFilters(parseAssetSearchParams({ subtype: "Project Photography" })),
  );
  const ppFacet = facets.subtype.find((s) => s.label === "Project Photography");
  check(
    "facet counts include Project Photography",
    (ppFacet?.count ?? 0) === bySubtypeLabel,
    `facet=${ppFacet?.count}`,
  );

  /* ---- createCollectionRecord (New-collection dialog insert path) ------- */
  const [owner] = await db.select({ id: users.id }).from(users).limit(1);
  if (!owner) {
    check("users row exists for collection harness", false, "run `npm run seed`");
  } else {
    const created = await createCollectionRecord("  Harness Test Collection  ", owner.id);
    const [row] = await db
      .select({ id: collections.id, name: collections.name })
      .from(collections)
      .where(eq(collections.id, created.id))
      .limit(1);
    check(
      "createCollectionRecord inserts + trims title",
      row?.name === "Harness Test Collection",
      `row=${JSON.stringify(row)}`,
    );
    await db.delete(collections).where(eq(collections.id, created.id));

    let threw = false;
    try {
      await createCollectionRecord("   ", owner.id);
    } catch {
      threw = true;
    }
    check("createCollectionRecord rejects blank titles", threw);
  }

  console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
  await closeDb();
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(async (err) => {
  console.error("verify-web-libs crashed:", err);
  await closeDb().catch(() => {});
  process.exit(1);
});
