"use client";

/**
 * AssetListTable — the list view (Task B1): table rows with thumb · title ·
 * type · project · year · size. Row title links open the lightbox with all
 * current URL state preserved.
 *
 * Task A2: client component now — a leading checkbox column joins the batch
 * selection store (same store as the grid, so switching views keeps the
 * selection); the header checkbox selects/deselects the whole page. The
 * BatchBar renders from here in list view.
 */

import Link from "next/link";

import { formatBytes, thumbUrl } from "@/lib/assets/format";
import { setSelected, useSelectedIds } from "@/lib/assets/batch";
import { hrefWith, type RawSearchParams } from "@/lib/assets/search-params";
import { ASSET_TYPE_LABELS, type AssetRow } from "@/lib/assets/types";

import { AssetThumb } from "./AssetThumb";
import { BatchBar, SelectCheckbox } from "./BatchBar";
import styles from "./assets.module.css";
import batchStyles from "./batch.module.css";

export function AssetListTable({
  items,
  sp,
}: {
  items: AssetRow[];
  sp: RawSearchParams;
}) {
  const selected = useSelectedIds();
  const anySelected = selected.size > 0;
  const pageIds = items.map((asset) => asset.id);
  const allOnPageSelected =
    pageIds.length > 0 && pageIds.every((id) => selected.has(id));

  return (
    <>
      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th className={batchStyles.listCheckCell}>
                <input
                  type="checkbox"
                  aria-label={
                    allOnPageSelected
                      ? "Deselect all assets on this page"
                      : "Select all assets on this page"
                  }
                  checked={allOnPageSelected}
                  onChange={() => setSelected(pageIds, !allOnPageSelected)}
                />
              </th>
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
              const isSelected = selected.has(asset.id);
              return (
                <tr key={asset.id}>
                  <td className={batchStyles.listCheckCell}>
                    <SelectCheckbox
                      assetId={asset.id}
                      title={asset.title}
                      selected={isSelected}
                      anySelected={anySelected}
                      className={batchStyles.listCheck}
                    />
                  </td>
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

      <BatchBar />
    </>
  );
}
