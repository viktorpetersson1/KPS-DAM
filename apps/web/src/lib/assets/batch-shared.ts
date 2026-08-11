/**
 * Server-safe batch/public-link vocabulary (Task A2). Dependency-free (no
 * react, no drizzle) so it can be imported from BOTH sides of the boundary:
 * client (BatchBar, Lightbox, lib/assets/batch.ts store) and server (the
 * /api/download/zip route, the /f/[publicId]/[variant] route,
 * public-links-actions.ts). The client-only selection store lives in
 * ./batch.ts — hooks must not be imported into route handlers.
 */

import type { DownloadReasonCategory } from "./types";

/* ------------------------------------------------------------------------- */
/*  Zip download contract (POST /api/download/zip)                           */
/* ------------------------------------------------------------------------- */

export const ZIP_SCOPES = ["original", "large"] as const;
export type ZipScope = (typeof ZIP_SCOPES)[number];

export const ZIP_SCOPE_LABELS: Record<ZipScope, string> = {
  original: "Original files",
  large: "Large previews (2048px)",
};

export interface ZipRequest {
  assetIds: string[];
  scope: ZipScope;
  reasonCategory: DownloadReasonCategory;
  /** Free-text detail from the reason dialog (maps to reason_text). */
  reason?: string;
}

export type ZipResult = { ok: true } | { ok: false; error: string };

/* ------------------------------------------------------------------------- */
/*  Public link-to-file contract (shared by Lightbox ⇄ server action ⇄ /f)   */
/* ------------------------------------------------------------------------- */

/** URL shape: /f/{publicId}/{variant} — the ONLY public per-asset surface. */
export const PUBLIC_LINK_VARIANTS = ["thumb", "preview", "large", "original"] as const;
export type PublicLinkVariant = (typeof PUBLIC_LINK_VARIANTS)[number];

export const PUBLIC_LINK_VARIANT_LABELS: Record<PublicLinkVariant, string> = {
  thumb: "Thumbnail (480px)",
  preview: "Preview (1200px)",
  large: "Large (2048px)",
  original: "Original file",
};

/** What getPublicLinkStatus (public-links-actions.ts) returns. */
export interface PublicLinkState {
  /** False for viewers/anonymous — the Lightbox section renders nothing. */
  canManage: boolean;
  enabled: boolean;
  /** The live public id when enabled (URL segment), else null. */
  publicId: string | null;
  /** Variants that will actually resolve (existing renditions + original). */
  variants: PublicLinkVariant[];
}
