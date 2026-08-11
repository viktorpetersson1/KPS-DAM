"use server";

/**
 * Permanent public "link to file" server actions (Task A2 — Bynder
 * link-to-file parity). URL shape: /f/{publicId}/{variant} (see
 * src/app/f/[publicId]/[variant]/route.ts; middleware already exempts /f/*).
 *
 * Schema reconciliation (deliberate): `assets.public_id` is NOT NULL in the
 * @kps-dam/core contract (every asset gets an unguessable id at ingest), so
 * "revoke nulls it" is expressed differently without touching the schema:
 *
 *   - the LIVE/REVOKED state lives in `assets.custom.public_link` (boolean;
 *     `custom` is the schema's designed jsonb escape hatch) — the /f route
 *     serves bytes ONLY when the flag is true;
 *   - mint sets the flag AND rotates public_id to a fresh 32-char base62
 *     (crypto) value — ingest-era ids are never exposed;
 *   - revoke clears the flag AND rotates public_id again, so the old URL is
 *     dead instantly and forever (re-minting issues a NEW link — the same
 *     revocation semantics as the B2 collection shares). While a link is
 *     live, repeated mints are idempotent: the URL is permanent.
 *
 * Role rule: admin/contributor manage links (requireEditor); viewers get
 * canManage:false from the status read and the Lightbox hides the section.
 * Originals ARE served on public links — Bynder does, it is deliberate.
 */

import { and, eq, inArray } from "drizzle-orm";
import { sql } from "drizzle-orm";

import { assetRenditions, assets, getDb } from "@kps-dam/core/db";

import { requireEditor, getIdentity } from "@/lib/collections/session";
import { UUID_RE, randomBase62 } from "@/lib/collections/share";
import { withDbRetry } from "@/lib/db";

import {
  PUBLIC_LINK_VARIANTS,
  type PublicLinkState,
  type PublicLinkVariant,
} from "./batch-shared";

/** 32-char base62 ≈ 190 bits — same entropy class as the share tokens. */
const PUBLIC_ID_LENGTH = 32;

export type PublicLinkMutation =
  | { ok: true; publicId: string }
  | { ok: false; error: string };

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isLive(custom: unknown): boolean {
  return (
    typeof custom === "object" &&
    custom !== null &&
    (custom as Record<string, unknown>).public_link === true
  );
}

/** jsonb merge that flips ONLY our key — other custom keys survive. */
function customWithFlag(enabled: boolean) {
  return sql`coalesce(${assets.custom}, '{}'::jsonb) || jsonb_build_object('public_link', ${enabled ? sql`true` : sql`false`})`;
}

/* ------------------------------------------------------------------------- */
/*  Status (Lightbox section data — also the role gate)                      */
/* ------------------------------------------------------------------------- */

export async function getPublicLinkStatus(assetId: string): Promise<PublicLinkState> {
  const none: PublicLinkState = {
    canManage: false,
    enabled: false,
    publicId: null,
    variants: [],
  };

  const identity = await getIdentity().catch(() => null);
  if (!identity || identity.role === "viewer") return none;
  if (!UUID_RE.test(assetId)) return { ...none, canManage: true };

  const db = getDb();
  const row = await withDbRetry(() =>
    db.query.assets.findFirst({
      where: eq(assets.id, assetId),
      columns: { id: true, publicId: true, custom: true, status: true },
    }),
  );
  if (!row || row.status !== "active" || !isLive(row.custom)) {
    return { ...none, canManage: true };
  }

  const renditionRows = await withDbRetry(() =>
    db
      .select({ kind: assetRenditions.kind })
      .from(assetRenditions)
      .where(
        and(
          eq(assetRenditions.assetId, row.id),
          inArray(assetRenditions.kind, ["thumb", "preview", "large"]),
        ),
      ),
  );
  const have = new Set<string>(renditionRows.map((r) => r.kind));
  const variants: PublicLinkVariant[] = PUBLIC_LINK_VARIANTS.filter(
    (v) => v === "original" || have.has(v),
  );

  return { canManage: true, enabled: true, publicId: row.publicId, variants };
}

/* ------------------------------------------------------------------------- */
/*  Mint / revoke                                                            */
/* ------------------------------------------------------------------------- */

export async function mintPublicLink(assetId: string): Promise<PublicLinkMutation> {
  try {
    await requireEditor();
  } catch (err) {
    return { ok: false, error: message(err) };
  }
  if (!UUID_RE.test(assetId)) return { ok: false, error: "Invalid asset id." };

  const db = getDb();
  const row = await db.query.assets.findFirst({
    where: eq(assets.id, assetId),
    columns: { id: true, publicId: true, custom: true, status: true },
  });
  if (!row || row.status !== "active") return { ok: false, error: "Asset not found." };

  // Already live → the link is PERMANENT; minting again returns the same URL.
  if (isLive(row.custom)) return { ok: true, publicId: row.publicId };

  // public_id is UNIQUE; collisions at 190 bits are cosmic-ray territory but
  // retry rather than 500 (same policy as the share-token mint in B2).
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    const publicId = randomBase62(PUBLIC_ID_LENGTH);
    try {
      await db
        .update(assets)
        .set({
          publicId,
          custom: customWithFlag(true),
          updatedAt: new Date(),
        })
        .where(eq(assets.id, assetId));
      return { ok: true, publicId };
    } catch (err) {
      lastError = err;
    }
  }
  return { ok: false, error: `Could not mint a public link: ${message(lastError)}` };
}

export async function revokePublicLink(assetId: string): Promise<PublicLinkMutation> {
  try {
    await requireEditor();
  } catch (err) {
    return { ok: false, error: message(err) };
  }
  if (!UUID_RE.test(assetId)) return { ok: false, error: "Invalid asset id." };

  const db = getDb();
  const row = await db.query.assets.findFirst({
    where: eq(assets.id, assetId),
    columns: { id: true },
  });
  if (!row) return { ok: false, error: "Asset not found." };

  // Flag off + rotate the id: the old URL 404s immediately and can never be
  // resurrected (a later re-mint issues a brand-new link).
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    const publicId = randomBase62(PUBLIC_ID_LENGTH);
    try {
      await db
        .update(assets)
        .set({
          publicId,
          custom: customWithFlag(false),
          updatedAt: new Date(),
        })
        .where(eq(assets.id, assetId));
      return { ok: true, publicId };
    } catch (err) {
      lastError = err;
    }
  }
  return { ok: false, error: `Could not revoke the public link: ${message(lastError)}` };
}
