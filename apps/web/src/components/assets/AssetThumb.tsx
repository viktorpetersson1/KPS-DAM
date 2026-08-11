"use client";

/**
 * AssetThumb — plain <img> with a graceful fallback (Task B1).
 *
 * Thumbs come from /api/files/derivatives/{assetId}/thumb.webp; assets whose
 * derivative pipeline hasn't run yet (derive_status pending/failed/none) 404
 * there, and the onError swap shows a quiet placeholder instead of a broken
 * image. Plain <img> by design: the thumbs ARE the optimized renditions, so
 * next/image would only re-optimize WebP output we already control.
 *
 * Fit is owned by the caller's class (.thumbImg = object-fit: scale-down —
 * tile-spec.md: Bynder never crops, logos and portraits are letterboxed
 * whole against the card), so this component stays fit-agnostic.
 */

import { useState } from "react";

import { cx } from "@/lib/design";

import styles from "./assets.module.css";

export function AssetThumb({
  src,
  alt,
  className,
}: {
  src: string;
  alt: string;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);

  if (failed) {
    return (
      <span className={cx(styles.thumbFallback, className)} aria-hidden="true">
        <svg width="28" height="28" viewBox="0 0 24 24" fill="none">
          <rect
            x="3.75"
            y="3.75"
            width="16.5"
            height="16.5"
            rx="1.5"
            stroke="currentColor"
            strokeWidth="1.5"
          />
          <circle cx="9" cy="9" r="1.75" stroke="currentColor" strokeWidth="1.5" />
          <path
            d="M4.5 17.5 10 12l4 4 2.5-2.5 3 3"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </span>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      decoding="async"
      className={className}
      onError={() => setFailed(true)}
    />
  );
}
