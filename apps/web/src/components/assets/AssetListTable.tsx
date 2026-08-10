/**
 * AssetListTable — the list view (Task B1): table rows with thumb · title ·
 * type · project · year · size. Server component; row title links open the
 * lightbox with all current URL state preserved.
 */

import Link from "next/link";

import { formatBytes, thumbUrl } from "@/lib/assets/format";
import { hrefWith, type RawSearchParams } from "@/lib/assets/search-params";
import { ASSET_TYPE_LABELS, type AssetRow } from "@/lib/assets/types";

import { AssetThumb } from "./AssetThumb";
import styles from "./assets.module.css";

export function AssetListTable({
  items,
  sp,
}: {
  items: AssetRow[];
  sp: RawSearchParams;
}) {
  return (
    <div className={styles.tableWrap}>
      <table className={styles.table}>
        <thead>
          <tr>
            <th className={styles.listThumbCell}>
              <span className="sr-only">Thumbnail</span>
            </th>
            <th>Title</th>
            <th>Type</th>
            <th>Project</th>
            <th>Year</th>
            <th>Size</th>
          </tr>
        </thead>
        <tbody>
          {items.map((asset) => {
            const href = hrefWith(sp, { mediaId: asset.id });
            return (
              <tr key={asset.id}>
                <td className={styles.listThumbCell}>
                  <Link href={href} scroll={false} tabIndex={-1} aria-hidden="true">
                    <AssetThumb
                      src={thumbUrl(asset.id)}
                      alt=""
                      className={styles.listThumb}
                    />
                  </Link>
                </td>
                <td>
                  <Link href={href} scroll={false} className={styles.rowLink}>
                    {asset.title}
                  </Link>
                </td>
                <td className={styles.tdMuted}>
                  {asset.subtypeLabel ?? ASSET_TYPE_LABELS[asset.assetType]}
                </td>
                <td className={styles.tdMuted}>{asset.projectName ?? "—"}</td>
                <td className={styles.tdMuted}>{asset.year ?? "—"}</td>
                <td className={styles.tdMuted}>{formatBytes(asset.bytes)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
