"use client";

/**
 * Batch-selection store + zip-download client helper (Task A2). CLIENT-ONLY
 * (hooks + DOM) — server code imports the shared vocabulary from
 * ./batch-shared.ts instead; the common types/constants are re-exported here
 * so client components need a single import.
 *
 * Selection is a module-scoped external store (useSyncExternalStore) — NO
 * URL state, no provider: AssetGrid, AssetListTable and BatchBar all import
 * the same module instance, so selection survives view switches
 * (grid ⇄ list), lightbox opens and pagination (all client-side URL updates
 * that never reload the module). "Clear" (or a full page load) resets it.
 */

import { useSyncExternalStore } from "react";

import type { ZipRequest, ZipResult } from "./batch-shared";

export {
  PUBLIC_LINK_VARIANTS,
  PUBLIC_LINK_VARIANT_LABELS,
  ZIP_SCOPES,
  ZIP_SCOPE_LABELS,
} from "./batch-shared";
export type {
  PublicLinkState,
  PublicLinkVariant,
  ZipRequest,
  ZipResult,
  ZipScope,
} from "./batch-shared";

/* ------------------------------------------------------------------------- */
/*  Selection store                                                          */
/* ------------------------------------------------------------------------- */

/** Snapshot identity matters to useSyncExternalStore: replace, never mutate. */
let selected: ReadonlySet<string> = new Set<string>();
const listeners = new Set<() => void>();

/** Stable server-render snapshot (hydration always sees "nothing selected"). */
const EMPTY: ReadonlySet<string> = new Set<string>();

function emit(next: ReadonlySet<string>): void {
  selected = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function toggleSelected(assetId: string): void {
  const next = new Set(selected);
  if (next.has(assetId)) {
    next.delete(assetId);
  } else {
    next.add(assetId);
  }
  emit(next);
}

/** Bulk toggle (list-view "select page" header checkbox). */
export function setSelected(assetIds: string[], on: boolean): void {
  const next = new Set(selected);
  for (const id of assetIds) {
    if (on) {
      next.add(id);
    } else {
      next.delete(id);
    }
  }
  emit(next);
}

export function clearSelection(): void {
  if (selected.size > 0) emit(new Set<string>());
}

/** The current selection (client components only — it is a React hook). */
export function useSelectedIds(): ReadonlySet<string> {
  return useSyncExternalStore(
    subscribe,
    () => selected,
    () => EMPTY,
  );
}

/* ------------------------------------------------------------------------- */
/*  Zip download (client side of POST /api/download/zip)                     */
/* ------------------------------------------------------------------------- */

/**
 * POST the batch to /api/download/zip, then hand the blob to the browser as
 * a normal file save. fetch+blob (not plain navigation) because the request
 * is a POST with a JSON body — the reason payload must reach the audit trail.
 */
export async function requestZipDownload(input: ZipRequest): Promise<ZipResult> {
  let response: Response;
  try {
    response = await fetch("/api/download/zip", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
  } catch {
    return { ok: false, error: "Network error — please try again." };
  }

  if (!response.ok) {
    let message = `Download failed (${response.status}).`;
    try {
      const body = (await response.json()) as { error?: string };
      if (typeof body.error === "string" && body.error !== "") message = body.error;
    } catch {
      /* non-JSON error body — keep the status message */
    }
    return { ok: false, error: message };
  }

  const blob = await response.blob();
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const match = /filename="([^"]+)"/.exec(disposition);
  const filename = match?.[1] ?? `kps-assets-${input.scope}.zip`;

  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // Give the click a tick to register before releasing the object URL.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return { ok: true };
}
