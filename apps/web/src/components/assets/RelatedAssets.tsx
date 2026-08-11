"use client";

/**
 * RelatedAssets — the strip along the bottom of the lightbox stage
 * (Bynder parity, GAP 2). Loads through the `queryRelatedAssets` server
 * action rather than props: the lightbox's server data contract (AssetDetail,
 * zone B1) stays untouched, exactly like PublicLinkSection in Lightbox.tsx.
 *
 * Ranking and the "why is this here" micro-label are decided server-side
 * (lib/assets/related.ts — CLIP neighbours first, then the metadata ladder).
 * This component is presentation only: a horizontal strip of thumbs that
 * deep-link to ?mediaId=…, so clicking one keeps the lightbox open and swaps
 * the asset, and browser back walks the trail.
 *
 * Renders NOTHING when there is nothing related — an empty strip stealing
 * vertical space from the stage would be worse than no strip.
 */

import Link from "next/link";
import { useEffect, useState } from "react";

import { queryRelatedAssets, type RelatedAsset } from "@/lib/assets/related";

import styles from "./lightbox.module.css";

export function RelatedAssets({
  assetId,
  /** Builds the ?mediaId= href for a sibling, preserving the current filters. */
  hrefForAsset,
}: {
  assetId: string;
  hrefForAsset: (id: string) => string;
}) {
  const [items, setItems] = useState<RelatedAsset[] | null>(null);

  useEffect(() => {
    let alive = true;
    setItems(null);
    queryRelatedAssets(assetId, 8)
      .then((rows) => {
        if (alive) setItems(rows);
      })
      .catch(() => {
        // A related-strip failure must never take the lightbox down.
        if (alive) setItems([]);
      });
    return () => {
      alive = false;
    };
  }, [assetId]);

  if (items === null) {
    return (
      <section className={styles.related} aria-busy="true">
        <h3 className={styles.relatedHead}>Related assets</h3>
        <div className={styles.relatedStrip}>
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className={styles.relatedSkeleton} />
          ))}
        </div>
      </section>
    );
  }

  if (items.length === 0) return null;

  return (
    <section className={styles.related}>
      <h3 className={styles.relatedHead}>Related assets</h3>
      <div className={styles.relatedStrip}>
        {items.map((item) => (
          <Link
            key={item.id}
            href={hrefForAsset(item.id)}
            scroll={false}
            className={styles.relatedItem}
            title={item.originalFilename}
          >
            <span className={styles.relatedThumb}>
              {/* Derivatives 404 for formats with no thumb; hide the broken
                  icon and let the tinted box + format badge stand in. */}
              <img
                src={item.thumbUrl}
                alt=""
                loading="lazy"
                onError={(event) => {
                  event.currentTarget.style.visibility = "hidden";
                }}
              />
            </span>
            <span className={styles.relatedTitle}>{item.title}</span>
            <span className={styles.relatedReason}>{item.reason}</span>
          </Link>
        ))}
      </div>
    </section>
  );
}
