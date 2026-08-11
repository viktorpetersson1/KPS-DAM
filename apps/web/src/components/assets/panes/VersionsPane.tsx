"use client";

/**
 * VersionsPane — the working pane's third tab (lightbox-spec §4, read half).
 *
 * Lists `asset_versions` newest-first: version number, date, who, size,
 * dimensions, the uploader's note, and a per-version download of that exact
 * stored original. The current version is badged — it is the file every share
 * link, embed and rendition currently resolves to.
 *
 * Assets that predate the versions table (the Bynder ETL, scripts/ingest.mjs)
 * have no rows; listAssetVersions() synthesises the live file as version 1 so
 * this tab tells the truth instead of showing an empty state.
 *
 * "Upload new version" is deliberately NOT here: replacing a file has to
 * re-run the derivative pipeline and write the version row in the same
 * transaction, which lives outside this component's zone.
 */

import { useEffect, useState } from "react";

import { listAssetVersions } from "@/lib/assets/asset-edit-actions";

import styles from "../lightbox.module.css";

import type { AssetVersionItem } from "./pane-types";

export function VersionsPane({ assetId }: { assetId: string }) {
  const [items, setItems] = useState<AssetVersionItem[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    setItems(null);
    setFailed(false);
    listAssetVersions(assetId)
      .then((rows) => {
        if (alive) setItems(rows);
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [assetId]);

  if (failed) {
    return <p className={styles.fieldError}>Could not load the version history.</p>;
  }
  if (items === null) {
    return <p className={styles.paneMuted}>Loading version history…</p>;
  }
  if (items.length === 0) {
    return <p className={styles.paneMuted}>No file history for this asset.</p>;
  }

  return (
    <ul className={styles.versionList}>
      {items.map((item) => (
        <li key={item.id} className={styles.versionRow}>
          <div className={styles.versionMain}>
            <div className={styles.versionTop}>
              <span className={styles.versionNo}>V{item.versionNo}</span>
              {item.isCurrent && <span className={styles.versionBadge}>Current</span>}
              <span className={styles.versionDate}>{item.createdAtLabel}</span>
            </div>
            <div className={styles.versionFile} title={item.filename}>
              {item.filename}
            </div>
            <div className={styles.versionMeta}>
              {[
                item.bytesLabel,
                item.dimensionsLabel,
                item.uploadedByName === null ? null : `by ${item.uploadedByName}`,
              ]
                .filter((v) => v !== null)
                .join(" · ")}
            </div>
            {item.note !== null && item.note !== "" && (
              <p className={styles.versionNote}>{item.note}</p>
            )}
          </div>
          {/* Plain <a>: a file response must not be intercepted by the router. */}
          <a href={item.downloadUrl} className={`btn btn--ghost ${styles.versionBtn}`}>
            Download
          </a>
        </li>
      ))}
    </ul>
  );
}
