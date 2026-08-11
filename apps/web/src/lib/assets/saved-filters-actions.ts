"use server";

/**
 * Server actions for per-user saved filters (Task A1, Bynder parity).
 *
 * saved_filters (schema.ts): user_id + name (unique per user) + filters
 * jsonb. We persist the URL-state record — { paramKey: string[] } limited to
 * SAVEABLE_PARAM_KEYS (q, the 13 filter dimensions, sort, dir) — so applying
 * a saved filter is just a router.push of the reconstructed querystring; no
 * server round-trip, no schema coupling beyond the params contract.
 *
 * Auth: any signed-in user, viewers included — saved filters are personal
 * bookmarks, not content mutations (requireIdentity, NOT requireEditor).
 * Rows are always scoped to the session user; ids from the client are only
 * ever combined with `user_id = me`.
 */

import { and, asc, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";

import { getDb, savedFilters } from "@kps-dam/core/db";

import { requireIdentity, getIdentity } from "@/lib/collections/session";

import { withDbRetry } from "../db";
import {
  SAVEABLE_PARAM_KEYS,
  UUID_RE,
  type SavedFilterActionResult,
  type SavedFilterItem,
} from "./search-params";

const NAME_MAX = 80;
const VALUES_PER_KEY_MAX = 50;
const VALUE_LENGTH_MAX = 200;

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Whitelist + clamp an incoming (or stored) params record. Unknown keys and
 * non-string values are dropped; a record that ends up empty returns null.
 * Runs on WRITE (client input) and on READ (stored jsonb) — defense both ways.
 */
function sanitizeParams(input: unknown): Record<string, string[]> | null {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return null;
  const out: Record<string, string[]> = {};
  for (const key of SAVEABLE_PARAM_KEYS) {
    const raw = (input as Record<string, unknown>)[key];
    if (raw === undefined) continue;
    const list = (Array.isArray(raw) ? raw : [raw])
      .filter((v): v is string => typeof v === "string")
      .map((v) => v.trim())
      .filter((v) => v !== "" && v.length <= VALUE_LENGTH_MAX)
      .slice(0, VALUES_PER_KEY_MAX);
    if (list.length > 0) out[key] = [...new Set(list)];
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** True when the record holds an actual filter (not just sort/dir). */
function hasRealFilter(params: Record<string, string[]>): boolean {
  return Object.keys(params).some((k) => k !== "sort" && k !== "dir");
}

/** Rebuild the querystring in stable SAVEABLE key order. */
function toQueryString(params: Record<string, string[]>): string {
  const qs = new URLSearchParams();
  for (const key of SAVEABLE_PARAM_KEYS) {
    for (const value of params[key] ?? []) qs.append(key, value);
  }
  return qs.toString();
}

/**
 * The session user's saved filters, name-sorted, querystrings precomputed.
 * Safe to call from server components (returns [] when signed out or when
 * a stored row no longer sanitizes to anything applicable).
 */
export async function listSavedFilters(): Promise<SavedFilterItem[]> {
  const identity = await getIdentity();
  if (identity === null) return [];

  const rows = await withDbRetry(() =>
    getDb()
      .select({
        id: savedFilters.id,
        name: savedFilters.name,
        filters: savedFilters.filters,
      })
      .from(savedFilters)
      .where(eq(savedFilters.userId, identity.user.id))
      .orderBy(asc(savedFilters.name)),
  );

  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    qs: toQueryString(sanitizeParams(row.filters) ?? {}),
  }));
}

/**
 * Save the current filter set under a name. Upserts on (user, name) — saving
 * an existing name overwrites it (Bynder behavior). Requires at least one
 * real filter (sort/dir alone are not worth a bookmark).
 */
export async function saveCurrentFilter(
  name: string,
  params: Record<string, string[]>,
): Promise<SavedFilterActionResult> {
  let userId: string;
  try {
    userId = (await requireIdentity()).user.id;
  } catch (err) {
    return { ok: false, error: message(err) };
  }

  const trimmed = String(name).trim();
  if (trimmed === "") return { ok: false, error: "Give this filter set a name." };
  if (trimmed.length > NAME_MAX) {
    return { ok: false, error: `Keep the name under ${NAME_MAX} characters.` };
  }

  const clean = sanitizeParams(params);
  if (clean === null || !hasRealFilter(clean)) {
    return { ok: false, error: "Nothing to save — apply at least one filter first." };
  }

  try {
    await getDb()
      .insert(savedFilters)
      .values({ userId, name: trimmed, filters: clean })
      .onConflictDoUpdate({
        target: [savedFilters.userId, savedFilters.name],
        set: { filters: clean },
      });
  } catch (err) {
    return { ok: false, error: `Could not save the filter: ${message(err)}` };
  }

  revalidatePath("/media");
  return { ok: true };
}

/** Delete one of MY saved filters (id is always scoped to the session user). */
export async function deleteSavedFilter(id: string): Promise<SavedFilterActionResult> {
  let userId: string;
  try {
    userId = (await requireIdentity()).user.id;
  } catch (err) {
    return { ok: false, error: message(err) };
  }

  if (!UUID_RE.test(id)) return { ok: false, error: "Invalid saved-filter id." };

  try {
    await getDb()
      .delete(savedFilters)
      .where(and(eq(savedFilters.id, id), eq(savedFilters.userId, userId)));
  } catch (err) {
    return { ok: false, error: `Could not delete the filter: ${message(err)}` };
  }

  revalidatePath("/media");
  return { ok: true };
}
