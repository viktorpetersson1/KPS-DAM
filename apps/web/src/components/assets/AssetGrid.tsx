"use client";

/**
 * AssetGrid — thumb-card grid view (Task B1).
 *
 * Geometry is the MEASURED Bynder tile (docs/design-reference/tile-spec.md):
 * borderless white card on a two-layer shadow, 8:5 image area that never
 * crops, translucent navy format badge bottom-right, 16px/400 caption. All of
 * that lives in assets.module.css — the markup below only names the parts.
 *
 * Hrefs are prebuilt from the raw searchParams so opening the lightbox
 * (?mediaId=) preserves every filter in the URL.
 *
 * Task A2: client component now — each card overlays a hover SelectCheckbox
 * (top-right, Bynder parity) wired to the URL-free selection store
 * (lib/assets/batch.ts), and the BatchBar renders from here (grid zone),
 * never from Toolbar/FilterBar.
 */

import Link from "next/link";

import { Badge } from "@/components/ui/Badge";
import { thumbUrl } from "@/lib/assets/format";
import { useSelectedIds } from "@/lib/assets/batch";
import {
  DEFAULT_ZOOM,
  hrefWith,
  type RawSearchParams,
  type ZoomLevel,
} from "@/lib/assets/search-params";
import type { AssetRow } from "@/lib/assets/types";

import { AssetThumb } from "./AssetThumb";
import { BatchBar, SelectCheckbox } from "./BatchBar";
import styles from "./assets.module.css";
import batchStyles from "./batch.module.css";

export function AssetGrid({
  items,
  sp,
  zoom = DEFAULT_ZOOM,
}: {
  items: AssetRow[];
  sp: RawSearchParams;
  /** ?zoom= tile size (Toolbar control). Drives grid-template-columns only. */
  zoom?: ZoomLevel;
}) {
  const selected = useSelectedIds();
  const anySelected = selected.size > 0;

  return (
    <>
      <ul className={styles.grid} data-zoom={zoom}>
        {items.map((asset) => {
          const isSelected = selected.has(asset.id);
          return (
            <li key={asset.id}>
              <Link
                href={hrefWith(sp, { mediaId: asset.id })}
                scroll={false}
                className={`${styles.cardLink} ${batchStyles.card}`}
                aria-label={`Open ${asset.title}`}
              >
                <span
                  className={`${styles.thumbWrap} ${
                    isSelected ? batchStyles.thumbSelected : ""
                  }`}
                >
                  <AssetThumb
                    src={thumbUrl(asset.id)}
                    alt={asset.title}
                    className={styles.thumbImg}
                  />
                  <Badge className={styles.formatBadge}>{asset.ext}</Badge>
                  <SelectCheckbox
                    assetId={asset.id}
                    title={asset.title}
                    selected={isSelected}
                    anySelected={anySelected}
                  />
                </span>
                {/* Bynder parity: cards caption with the asset TITLE — the original
                    filename stays visible in the lightbox details panel. */}
                <span className={styles.caption} title={asset.title}>
                  {asset.title}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>

      <BatchBar />
    </>
  );
}
