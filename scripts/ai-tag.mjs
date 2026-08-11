/**
 * ai-tag.mjs — Claude auto-tagging + captions for image assets (Task B1,
 * PLAN.md Part 5 Phase 4 "Claude batch auto-tag/caption (ANTHROPIC_API_KEY-
 * gated)").
 *
 * OPTIONAL-KEY feature: without ANTHROPIC_API_KEY the script prints how to
 * enable it and exits 0 — nothing in the pipeline depends on it.
 *
 * With a key: every image asset that has a preview rendition and NO tags yet
 * is sent (preview WebP, base64) to Claude (claude-sonnet-5) with a strict
 * JSON schema (structured outputs): 3–6 lower-case tags drawn from — or
 * beyond — a suggested vocabulary (existing tags + subtype-derived terms),
 * plus a one-line caption. Results are upserted:
 *   - tags (unique on name, lower-case contract) + asset_tags links;
 *   - assets.description filled with the caption ONLY when empty;
 *   - assets.search_meta rewritten (project + tags, weight B — same contract
 *     as seed-tags.mjs) so search_tsv regenerates.
 *
 * Idempotent/resumable: only untagged assets are candidates, and each asset
 * commits as it finishes — Ctrl-C loses nothing. Failures on individual
 * assets are logged and skipped (exit code 1 at the end).
 *
 * Usage:    node scripts/ai-tag.mjs [--limit N]
 * Requires: DB up + migrated + assets ingested (preview renditions exist).
 *           ANTHROPIC_API_KEY in the environment or repo .env.
 */

import fs from "node:fs/promises";
import { parseArgs } from "node:util";

import { and, asc, eq, inArray, like, sql } from "drizzle-orm";
import {
  createDb,
  assetRenditions,
  assetSubtypes,
  assetTags,
  assets,
  locations,
  projects,
  tags,
} from "@kps-dam/core/db";

import { loadEnv } from "./lib/env.mjs";
import { pathForKey } from "./lib/storage.mjs";

loadEnv();

const MODEL = "claude-sonnet-5";
const MAX_TOKENS = 1024;

/** Structured-output schema: 3–6 tags + one-line caption (counts enforced in
 *  the prompt — array min/max constraints are not supported by the API). */
const OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    tags: {
      type: "array",
      items: { type: "string" },
      description:
        "3-6 short lower-case tags (single words or hyphenated), most specific first",
    },
    caption: {
      type: "string",
      description: "One-line factual caption for the image (max ~15 words)",
    },
  },
  required: ["tags", "caption"],
  additionalProperties: false,
};

/** tags.name contract: lower-case, trimmed, spaces → hyphens. */
const normalizeTag = (s) =>
  s
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9-]/g, "")
    .replace(/-{2,}/g, "-")
    .replace(/^-|-$/g, "");

async function main() {
  const { values } = parseArgs({ options: { limit: { type: "string" } } });
  const limit = Number.parseInt(values.limit ?? "", 10) || undefined;

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    console.log(
      "ai-tag: ANTHROPIC_API_KEY is not set — skipping (this feature is optional).\n" +
        "\n" +
        "To enable Claude auto-tagging + captions:\n" +
        "  1. Get an API key at https://platform.claude.com/\n" +
        "  2. Add ANTHROPIC_API_KEY=sk-ant-... to the repo .env (gitignored)\n" +
        "  3. Re-run: node scripts/ai-tag.mjs\n" +
        "\n" +
        "It batches un-tagged image assets to claude-sonnet-5 (3-6 tags + a\n" +
        "one-line caption each) and upserts tags / asset_tags / empty descriptions.",
    );
    return; // exit 0 — never a failure when the key is absent
  }

  // SDK loaded lazily so `node --check` / key-less runs never require it.
  const { default: Anthropic } = await import("@anthropic-ai/sdk");
  const client = new Anthropic({ apiKey });

  const db = createDb(); // DB_POOL_MAX=1 contract governs pool size locally

  try {
    /* ---- suggested vocabulary: existing tags + curated visual terms ------ */
    const existingTags = await db.select({ name: tags.name }).from(tags);
    const vocab = [
      ...new Set([
        ...existingTags.map((t) => t.name),
        "office",
        "reception",
        "meeting-room",
        "workstations",
        "interior",
        "exterior",
        "event",
        "people",
        "portrait",
        "team",
        "construction",
        "site",
        "logo",
        "branding",
        "signage",
        "plants",
        "night",
        "aerial",
      ]),
    ].sort();

    /* ---- candidates: image assets with a preview and zero tags ----------- */
    let query = db
      .select({
        id: assets.id,
        title: assets.title,
        description: assets.description,
        projectId: assets.projectId,
        previewKey: assetRenditions.s3Key,
        previewMime: assetRenditions.mime,
      })
      .from(assets)
      .innerJoin(
        assetRenditions,
        and(eq(assetRenditions.assetId, assets.id), eq(assetRenditions.kind, "preview")),
      )
      .where(
        and(
          like(assets.mime, "image/%"),
          eq(assets.status, "active"),
          sql`not exists (select 1 from asset_tags at where at.asset_id = ${assets.id})`,
        ),
      )
      .orderBy(asc(assets.title));
    if (limit !== undefined) query = query.limit(limit);
    const candidates = await query;

    if (candidates.length === 0) {
      console.log("Nothing to do — every image asset already has tags.");
      return;
    }
    console.log(`Tagging ${candidates.length} asset(s) with ${MODEL} …`);

    const projectRows = await db.select().from(projects);
    const projectById = new Map(projectRows.map((r) => [r.id, r.name]));

    let tagged = 0;
    let failed = 0;

    for (const row of candidates) {
      try {
        const imageData = (await fs.readFile(pathForKey(row.previewKey))).toString("base64");

        const response = await client.messages.create({
          model: MODEL,
          max_tokens: MAX_TOKENS,
          system:
            "You tag corporate brand-portal images (fit-out projects, offices, " +
            "events, staff, logos) for search. Be factual and specific; never " +
            "guess names of people or clients.",
          output_config: {
            format: { type: "json_schema", schema: OUTPUT_SCHEMA },
          },
          messages: [
            {
              role: "user",
              content: [
                {
                  type: "image",
                  source: {
                    type: "base64",
                    media_type: row.previewMime || "image/webp",
                    data: imageData,
                  },
                },
                {
                  type: "text",
                  text:
                    "Tag this image with 3-6 short lower-case tags describing what " +
                    "is visible, most specific first. Prefer terms from this " +
                    `vocabulary when they fit, but go beyond it when needed: ${vocab.join(", ")}. ` +
                    "Also write a one-line factual caption (max 15 words).",
                },
              ],
            },
          ],
        });

        if (response.stop_reason === "refusal") {
          failed++;
          console.error(`FAIL   ${row.title}: model refused`);
          continue;
        }
        const textBlock = response.content.find((b) => b.type === "text");
        const parsed = JSON.parse(textBlock?.text ?? "{}");
        const tagNames = [
          ...new Set((parsed.tags ?? []).map(normalizeTag).filter((t) => t.length > 1)),
        ].slice(0, 6);
        const caption = typeof parsed.caption === "string" ? parsed.caption.trim() : "";

        if (tagNames.length === 0) {
          failed++;
          console.error(`FAIL   ${row.title}: no usable tags in response`);
          continue;
        }

        /* ---- upsert tags + links (same shape as seed-tags.mjs) ---------- */
        await db
          .insert(tags)
          .values(tagNames.map((name) => ({ name })))
          .onConflictDoNothing({ target: tags.name });
        const tagRows = await db
          .select({ id: tags.id, name: tags.name })
          .from(tags)
          .where(inArray(tags.name, tagNames));
        await db
          .insert(assetTags)
          .values(tagRows.map((t) => ({ assetId: row.id, tagId: t.id })))
          .onConflictDoNothing();

        /* ---- caption → empty description only; search_meta rewrite ------ */
        const projectName = row.projectId ? projectById.get(row.projectId) : undefined;
        const meta = [projectName, ...tagNames].filter(Boolean).join(" ") || null;
        const patch = { searchMeta: meta, updatedAt: new Date() };
        if (caption !== "" && (row.description === null || row.description.trim() === "")) {
          patch.description = caption;
        }
        await db.update(assets).set(patch).where(eq(assets.id, row.id));

        tagged++;
        console.log(`tag    ${row.title} → [${tagNames.join(", ")}] — ${caption}`);
      } catch (err) {
        failed++;
        console.error(`FAIL   ${row.title}: ${err.message}`);
      }
    }

    console.log(
      `Done: ${tagged} tagged, ${failed} failed, ${candidates.length} candidate(s).`,
    );
    if (failed > 0) process.exitCode = 1;
  } finally {
    await db.$client.end();
  }
}

main().catch((err) => {
  console.error(`Auto-tag run failed: ${err.message}`);
  console.error("Is the database up and migrated?  npm run db:up  &&  npm run db:migrate");
  process.exitCode = 1;
});
