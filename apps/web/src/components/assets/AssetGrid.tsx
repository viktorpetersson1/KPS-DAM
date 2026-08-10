/**
 * AssetGrid — thumb-card grid view (Task B1; design-tokens.md: 5 columns at
 * ~1520px, title captions 14px, format badge bottom-right of the thumb).
 * Server component: hrefs are prebuilt from the raw searchParams so opening
 * the lightbox (?mediaId=) preserves every filter in the URL.
 */

import Link from "next/link";

import { Badge } from "@/components/ui/Badge";
import { thumbUrl } from "@/lib/assets/format";
import { hrefWith, type RawSearchParams } from "@/lib/assets/search-params";
import type { AssetRow } from "@/lib/assets/types";

import { AssetThumb } from "./AssetThumb";
import styles from "./assets.module.css";

export function AssetGrid({ items, sp }: { items: AssetRow[]; sp: RawSearchParams }) {
  return (
    <ul className={styles.grid}>
      {items.map((asset) => (
        <li key={asset.id}>
          <Link
            href={hrefWith(sp, { mediaId: asset.id })}
            scroll={false}
            className={styles.cardLink}
            aria-label={`Open ${asset.title}`}
          >
            <span className={styles.thumbWrap}>
              <AssetThumb
                src={thumbUrl(asset.id)}
                alt={asset.title}
                className={styles.thumbImg}
              />
              <Badge className={styles.formatBadge}>{asset.ext}</Badge>
            </span>
            {/* Bynder parity: cards caption with the asset TITLE — the original
                filename stays visible in the lightbox details panel. */}
            <span className={styles.caption} title={asset.title}>
              {asset.title}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
