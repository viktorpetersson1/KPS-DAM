"use client";

/**
 * VersionsPane — the working pane's third tab (lightbox spec §4).
 *
 *   ┌──────┬───────────────────────────────────────────┐
 *   │ 56px │ [v3] CURRENT   12 Aug 2026                │
 *   │ thumb│ Mart_Brand_Guidelines.pdf                 │
 *   │  or  │ 11.3 MB · 1449 × 2048px · by Dev Admin    │
 *   │ glyph│ │ "reissued with the new logo lockup"     │
 *   │      │ [ Download ]  [ Restore ]                 │
 *   └──────┴───────────────────────────────────────────┘
 *   ┌ Upload new version ───────────────────────────────┐
 *   │ file picker · optional note · [Upload new version]│
 *   └───────────────────────────────────────────────────┘
 *
 * Contract with the pane agent: mount `<VersionsPane assetId={detail.id} />`
 * in the Versions tab. Nothing else is required — role, history and the
 * upload/restore controls all resolve inside. `onChanged` is optional (the
 * component already calls router.refresh() itself after a mutation, so the
 * stage image, the Info rows and the grid behind the overlay re-read).
 *
 * Everything crosses the wire through lib/assets/version-actions.ts, which
 * re-checks the session role server-side; `canUpload` / `canRestore` here are
 * UI hints only and a viewer who forges a call still gets refused.
 *
 * Never empty: `asset_versions` carries one row per version INCLUDING the live
 * one (packages/core schema + the v1 backfill), so a real asset always has at
 * least v1. The empty branch below exists only for a genuinely broken row.
 */

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

import { loadVersions, restoreVersion, uploadNewVersion } from "@/lib/assets/version-actions";
import type { AssetVersionRow, VersionsView } from "@/lib/assets/versions";

import styles from "./versions.module.css";

/** Version notes are advisory changelog text, not prose — keep them short. */
const MAX_NOTE = 500;

export function VersionsPane({
  assetId,
  onChanged,
}: {
  assetId: string;
  /** Called after a successful upload/restore, on top of router.refresh(). */
  onChanged?: () => void;
}) {
  const router = useRouter();
  const [view, setView] = useState<VersionsView | null>(null);
  /** A mutation is in flight — freezes every row action and the upload form. */
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  const load = useCallback(
    async (signal?: { cancelled: boolean }) => {
      try {
        const next = await loadVersions(assetId);
        if (signal?.cancelled !== true) setView(next);
      } catch {
        if (signal?.cancelled !== true) {
          setView({ ok: false, error: "Could not load version history." });
        }
      }
    },
    [assetId],
  );

  useEffect(() => {
    const signal = { cancelled: false };
    setView(null);
    setFlash(null);
    void load(signal);
    return () => {
      signal.cancelled = true;
    };
  }, [load]);

  /** Shared tail of both mutations: report, re-read, refresh the server tree. */
  const settle = useCallback(
    async (result: { ok: true; message: string } | { ok: false; error: string }) => {
      if (result.ok) {
        setFlash({ tone: "ok", text: result.message });
        await load();
        router.refresh();
        onChanged?.();
      } else {
        setFlash({ tone: "error", text: result.error });
      }
    },
    [load, onChanged, router],
  );

  const onUpload = useCallback(
    async (file: File, note: string): Promise<boolean> => {
      setBusy(true);
      setFlash(null);
      try {
        const result = await uploadNewVersion(assetId, file, note);
        await settle(result);
        return result.ok;
      } catch (error) {
        setFlash({
          tone: "error",
          text: error instanceof Error ? error.message : "Upload failed.",
        });
        return false;
      } finally {
        setBusy(false);
      }
    },
    [assetId, settle],
  );

  const onRestore = useCallback(
    async (versionNo: number) => {
      setBusy(true);
      setFlash(null);
      try {
        await settle(await restoreVersion(assetId, versionNo));
      } catch (error) {
        setFlash({
          tone: "error",
          text: error instanceof Error ? error.message : "Restore failed.",
        });
      } finally {
        setBusy(false);
      }
    },
    [assetId, settle],
  );

  if (view === null) {
    return <p className={styles.paneStatus}>Loading version history…</p>;
  }
  if (!view.ok) {
    return <p className={styles.paneError}>{view.error}</p>;
  }

  return (
    <div className={styles.pane}>
      <ul className={styles.list}>
        {view.versions.map((version) => (
          <VersionRow
            key={version.id}
            version={version}
            /* Restoring the live file would be a no-op version bump. */
            canRestore={view.canRestore && !version.isCurrent}
            busy={busy}
            onRestore={() => void onRestore(version.versionNo)}
          />
        ))}
      </ul>

      {view.canUpload && (
        <UploadNewVersion
          busy={busy}
          nextVersionNo={view.currentVersionNo + 1}
          onSubmit={onUpload}
        />
      )}

      {flash !== null && (
        <p
          className={flash.tone === "ok" ? styles.formOk : styles.formError}
          role="status"
          aria-live="polite"
        >
          {flash.text}
        </p>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*  One version                                                               */
/* -------------------------------------------------------------------------- */

function VersionRow({
  version,
  canRestore,
  busy,
  onRestore,
}: {
  version: AssetVersionRow;
  canRestore: boolean;
  busy: boolean;
  onRestore: () => void;
}) {
  const meta = [
    version.bytesLabel,
    version.dimensionsLabel,
    version.uploaderName === null ? null : `by ${version.uploaderName}`,
  ]
    .filter((part): part is string => part !== null && part !== "")
    .join(" · ");

  return (
    <li className={`${styles.row} ${version.isCurrent ? styles.rowCurrent : ""}`}>
      <div className={styles.thumb}>
        {version.thumbUrl !== null ? (
          /* Only the current version has derivatives — they always mirror the
             live file, so an older row would show the WRONG picture. */
          <img src={version.thumbUrl} alt="" />
        ) : (
          <span className={styles.glyphWrap}>
            <FileGlyph />
            <span className={styles.glyphExt}>{version.ext}</span>
          </span>
        )}
      </div>

      <div className={styles.rowBody}>
        <div className={styles.rowHead}>
          <span className={styles.versionBadge}>v{version.versionNo}</span>
          {version.isCurrent && <span className={styles.currentTag}>Current</span>}
          <span className={styles.rowDate}>{version.createdAtLabel}</span>
        </div>

        <div className={styles.rowFilename} title={version.filename}>
          {version.filename}
        </div>
        {meta !== "" && <div className={styles.rowMeta}>{meta}</div>}
        {version.note !== null && version.note !== "" && (
          <p className={styles.rowNote}>{version.note}</p>
        )}

        <div className={styles.rowActions}>
          {/* Plain <a>: a file response must not be caught by the client
              router. The route streams THIS version's stored original and
              writes its own download_events row (variant 'version'). */}
          <a
            href={version.downloadUrl}
            className={`btn btn--ghost ${styles.rowBtn}`}
            download={version.filename}
          >
            Download
          </a>
          {canRestore && (
            <button
              type="button"
              className={`btn btn--ghost ${styles.rowBtn}`}
              disabled={busy}
              onClick={onRestore}
              title={`Make v${version.versionNo} the current file again`}
            >
              {busy ? "Working…" : "Restore"}
            </button>
          )}
        </div>
      </div>
    </li>
  );
}

/* -------------------------------------------------------------------------- */
/*  Upload new version                                                        */
/* -------------------------------------------------------------------------- */

function UploadNewVersion({
  busy,
  nextVersionNo,
  onSubmit,
}: {
  busy: boolean;
  nextVersionNo: number;
  /** Resolves true when the version was committed. */
  onSubmit: (file: File, note: string) => Promise<boolean>;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [note, setNote] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);

  async function submit() {
    if (file === null) {
      setLocalError("Choose a file first.");
      return;
    }
    setLocalError(null);
    const committed = await onSubmit(file, note);
    // Only clear on success — a failed upload keeps the user's file and note
    // so they can read the error and retry without re-picking the file.
    if (!committed) return;
    setFile(null);
    setNote("");
    if (fileRef.current !== null) fileRef.current.value = "";
  }

  return (
    <div className={styles.uploadBox}>
      <span className={styles.microLabel}>Upload new version</span>
      <p className={styles.uploadHint}>
        Replaces the current file as <strong>v{nextVersionNo}</strong> and
        regenerates the previews. The asset ID, its public link and every share
        and embed keep working — nothing downstream breaks.
      </p>

      <label className={styles.field}>
        <input
          ref={fileRef}
          type="file"
          className={styles.fileInput}
          disabled={busy}
          aria-label="New version file"
          onChange={(event) => {
            setFile(event.currentTarget.files?.[0] ?? null);
            setLocalError(null);
          }}
        />
      </label>

      <label className={styles.field}>
        <span className={styles.microLabel}>Note (optional)</span>
        <textarea
          className={`input ${styles.noteInput}`}
          rows={2}
          value={note}
          maxLength={MAX_NOTE}
          disabled={busy}
          placeholder="What changed in this version?"
          onChange={(event) => setNote(event.currentTarget.value)}
        />
      </label>

      <div className={styles.uploadActions}>
        <button
          type="button"
          className="btn btn--primary"
          disabled={busy || file === null}
          onClick={() => void submit()}
        >
          {busy ? "Uploading…" : "Upload new version"}
        </button>
        {file !== null && !busy && (
          <span className={styles.rowMeta} title={file.name}>
            {file.name}
          </span>
        )}
      </div>

      {localError !== null && <p className={styles.formError}>{localError}</p>}
      {busy && (
        <p className={styles.formNote}>
          Storing the file and regenerating derivatives — this can take a
          moment for large documents and video.
        </p>
      )}
    </div>
  );
}

/** Neutral document glyph for superseded versions (no derivative exists). */
function FileGlyph() {
  return (
    <svg width="22" height="26" viewBox="0 0 22 26" fill="none" aria-hidden="true">
      <path
        d="M3 2.5h9.5L19 8.7V23a1.5 1.5 0 0 1-1.5 1.5h-14A1.5 1.5 0 0 1 2 23V4a1.5 1.5 0 0 1 1-1.5Z"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
      <path d="M12.4 2.6v6.2h6.3" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
    </svg>
  );
}
