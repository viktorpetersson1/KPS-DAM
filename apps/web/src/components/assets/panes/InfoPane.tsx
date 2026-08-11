"use client";

/**
 * InfoPane — the working pane's default tab (lightbox-spec §2).
 *
 * Order is Bynder's, values are ours:
 *   [editable title]  [editable description / "Add description"]
 *   Date published · Date added · Original filename · Added by · Resolution ·
 *   Author (EXIF)
 *   ── then our taxonomy: Company · Asset Type · Sub-Type · Project ·
 *      Campaign · Location · Year · Terms of use · Tags
 *
 * Read-only rows come from AssetDetail (the server contract another zone
 * owns) so they are correct on first paint; Author + Date published are the
 * two rows AssetDetail does not carry and arrive with `pane` from
 * loadAssetPane(). VIEWERS NEVER SEE AN INPUT — `canEdit` is decided
 * server-side and the editable controls are simply not rendered.
 *
 * `extras` is where the Lightbox injects the surfaces it already owns
 * (Available files, Crop, Public link) so nothing is duplicated.
 */

import type { ReactNode } from "react";

import { Badge } from "@/components/ui/Badge";
import type { AssetDetail } from "@/lib/assets/types";

import styles from "../lightbox.module.css";

import { EditableField } from "./EditableField";
import { MAX_DESCRIPTION, MAX_TITLE, type AssetPaneData } from "./pane-types";

export function InfoPane({
  detail,
  pane,
  onSaveTitle,
  onSaveDescription,
  extras,
}: {
  detail: AssetDetail;
  /** null while loadAssetPane() is in flight. */
  pane: AssetPaneData | null;
  onSaveTitle: (next: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  onSaveDescription: (
    next: string,
  ) => Promise<{ ok: true } | { ok: false; error: string }>;
  extras?: ReactNode;
}) {
  const canEdit = pane?.canEdit === true;

  const fileRows: Array<[string, string | null]> = [
    ["Date published", pane?.datePublishedLabel ?? null],
    ["Date added", detail.uploadedAtLabel],
    ["Original filename", detail.originalFilename],
    ["Added by", detail.uploaderName],
    ["Resolution", detail.dimensionsLabel],
    ["Author", pane?.author ?? null],
    ["Duration", detail.durationLabel],
    ["Pages", detail.pages === null ? null : String(detail.pages)],
    ["File size", detail.bytesLabel],
  ];

  const taxonomyRows: Array<[string, string | null]> = [
    ["Company", detail.companyLabel],
    ["Asset Type", detail.typeLabel],
    ["Sub-Type", detail.subtypeLabel],
    ["Project", detail.projectName],
    ["Campaign", detail.campaignName],
    ["Location", detail.locationName],
    ["Year", detail.year === null ? null : String(detail.year)],
    ["Terms of use", detail.termsLabel],
  ];

  return (
    <div className={styles.infoPane}>
      <EditableField
        value={detail.title}
        onSave={onSaveTitle}
        canEdit={canEdit}
        label="Asset title"
        placeholder="Untitled asset"
        maxLength={MAX_TITLE}
        variant="title"
      />

      <EditableField
        value={detail.description ?? ""}
        onSave={onSaveDescription}
        canEdit={canEdit}
        label="Asset description"
        placeholder="Add description"
        maxLength={MAX_DESCRIPTION}
        multiline
      />

      <MetaRows rows={fileRows} />

      <h3 className={styles.paneHead}>Metadata</h3>
      <MetaRows rows={taxonomyRows} />

      <h3 className={styles.paneHead}>Tags</h3>
      {detail.tags.length === 0 ? (
        <p className={styles.paneMuted}>No tags yet.</p>
      ) : (
        <div className={styles.tagRow}>
          {detail.tags.map((tag) => (
            <Badge key={tag}>{tag}</Badge>
          ))}
        </div>
      )}

      {extras}
    </div>
  );
}

/** Label/value grid; a row with no value is dropped, not shown as "—". */
function MetaRows({ rows }: { rows: Array<[string, string | null]> }) {
  const present = rows.filter((row): row is [string, string] => {
    const value = row[1];
    return value !== null && value !== "";
  });
  if (present.length === 0) return null;
  return (
    <dl className={styles.rows}>
      {present.map(([label, value]) => (
        <div key={label} className={styles.row}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}
