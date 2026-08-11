"use client";

/**
 * BatchBar + friends (Task A2 — Bynder batch-action parity).
 *
 * Exports:
 *   BatchBar                    — fixed navy bar, renders when selection n>0:
 *                                 "{n} selected · Add to collection ·
 *                                 Download · Clear". Rendered from within
 *                                 AssetGrid / AssetListTable (this zone) —
 *                                 NOT wired into Toolbar/FilterBar.
 *   SelectCheckbox              — the hover checkbox both views overlay on
 *                                 cards/rows (selection store in
 *                                 lib/assets/batch.ts).
 *   BatchDownloadDialog         — the download-reason dialog for zips
 *                                 (mirrors DownloadOriginalDialog: category
 *                                 select + free text), plus the zip scope
 *                                 choice; POSTs /api/download/zip and saves
 *                                 the blob.
 *   CollectionDownloadAllButton — "Download all" for /collections/[id],
 *                                 driving the same endpoint with the
 *                                 collection's asset ids.
 *
 * Add-to-collection imports the EXPORTED addAssetsToCollection action from
 * lib/collections/actions (cross-zone contract — imported, not
 * reimplemented); the picker lists collections from /api/collections/options.
 */

import { useEffect, useRef, useState, type FormEvent } from "react";

import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Select } from "@/components/ui/Select";
import { addAssetsToCollection } from "@/lib/collections/actions";
import {
  ZIP_SCOPES,
  ZIP_SCOPE_LABELS,
  clearSelection,
  requestZipDownload,
  toggleSelected,
  useSelectedIds,
  type ZipScope,
} from "@/lib/assets/batch";
import {
  DOWNLOAD_REASON_LABELS,
  DOWNLOAD_REASON_VALUES,
  type DownloadReasonCategory,
} from "@/lib/assets/types";
import { formatCount } from "@/lib/assets/format";

import assetStyles from "./assets.module.css";
import styles from "./batch.module.css";

/* ------------------------------------------------------------------------- */
/*  SelectCheckbox — shared by grid cards and list rows                      */
/* ------------------------------------------------------------------------- */

export function SelectCheckbox({
  assetId,
  title,
  selected,
  anySelected,
  className,
}: {
  assetId: string;
  title: string;
  selected: boolean;
  /** When a batch exists every checkbox stays visible (Bynder behavior). */
  anySelected: boolean;
  className?: string;
}) {
  const classes = [
    styles.check,
    selected ? styles.checkChecked : "",
    !selected && anySelected ? styles.checkVisible : "",
    className ?? "",
  ]
    .filter((c) => c !== "")
    .join(" ");

  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={selected}
      aria-label={selected ? `Deselect ${title}` : `Select ${title}`}
      className={classes}
      onClick={(event) => {
        // Cards wrap the checkbox in the lightbox <Link> — a select must
        // never navigate.
        event.preventDefault();
        event.stopPropagation();
        toggleSelected(assetId);
      }}
    >
      {selected && (
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
          <path
            d="M2.5 6.5 5 9l4.5-6"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )}
    </button>
  );
}

/* ------------------------------------------------------------------------- */
/*  BatchDownloadDialog — zip reason dialog (DownloadOriginalDialog pattern) */
/* ------------------------------------------------------------------------- */

export function BatchDownloadDialog({
  assetIds,
  open,
  onClose,
  onDownloaded,
}: {
  assetIds: string[];
  open: boolean;
  onClose: () => void;
  /** Called after the blob save kicked off (BatchBar clears selection). */
  onDownloaded?: () => void;
}) {
  const [scope, setScope] = useState<ZipScope>("original");
  const [category, setCategory] = useState<DownloadReasonCategory | "">("");
  const [text, setText] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function close() {
    setPending(false);
    setError(null);
    onClose();
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (category === "") {
      setError("Please choose a download reason.");
      return;
    }
    setPending(true);
    setError(null);
    const result = await requestZipDownload({
      assetIds,
      scope,
      reasonCategory: category,
      reason: text.trim() === "" ? undefined : text.trim(),
    });
    if (!result.ok) {
      setError(result.error);
      setPending(false);
      return;
    }
    setPending(false);
    onDownloaded?.();
    close();
  }

  const n = assetIds.length;

  return (
    <Dialog open={open} onClose={close} title={`Download ${n} ${n === 1 ? "file" : "files"}`}>
      <form className={assetStyles.reasonForm} onSubmit={handleSubmit}>
        <p style={{ margin: 0, fontSize: 13, color: "var(--muted)" }}>
          Downloads are recorded. The files arrive as a single zip archive.
        </p>

        <label className={assetStyles.reasonLabel}>
          Files
          <Select
            value={scope}
            onChange={(event) => setScope(event.target.value as ZipScope)}
          >
            {ZIP_SCOPES.map((value) => (
              <option key={value} value={value}>
                {ZIP_SCOPE_LABELS[value]}
              </option>
            ))}
          </Select>
        </label>

        <label className={assetStyles.reasonLabel}>
          Reason
          <Select
            value={category}
            required
            onChange={(event) =>
              setCategory(event.target.value as DownloadReasonCategory | "")
            }
          >
            <option value="" disabled>
              Select a reason…
            </option>
            {DOWNLOAD_REASON_VALUES.map((value) => (
              <option key={value} value={value}>
                {DOWNLOAD_REASON_LABELS[value]}
              </option>
            ))}
          </Select>
        </label>

        <label className={assetStyles.reasonLabel}>
          Details (optional)
          <textarea
            className={`input ${assetStyles.reasonTextarea}`}
            value={text}
            maxLength={2000}
            placeholder="e.g. Adidas tender submission, Q3 case study…"
            onChange={(event) => setText(event.target.value)}
          />
        </label>

        {error !== null && <p className={assetStyles.formError}>{error}</p>}

        <div className={assetStyles.formActions}>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" disabled={pending}>
            {pending ? "Preparing zip…" : "Download zip"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/* ------------------------------------------------------------------------- */
/*  Add-to-collection picker (popover over the bar)                          */
/* ------------------------------------------------------------------------- */

interface CollectionOption {
  id: string;
  name: string;
}

function AddToCollection({ assetIds }: { assetIds: string[] }) {
  const [open, setOpen] = useState(false);
  const [options, setOptions] = useState<CollectionOption[] | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  /* Lazy-load the collection list on first open. */
  useEffect(() => {
    if (!open || options !== null) return;
    let alive = true;
    fetch("/api/collections/options")
      .then(async (res) => {
        if (!res.ok) throw new Error(`(${res.status})`);
        const body = (await res.json()) as { collections: CollectionOption[] };
        if (alive) setOptions(body.collections);
      })
      .catch(() => {
        if (alive) setError("Could not load collections.");
      });
    return () => {
      alive = false;
    };
  }, [open, options]);

  /* Outside click / Escape closes the popover. */
  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  async function pick(option: CollectionOption) {
    setPendingId(option.id);
    setMessage(null);
    setError(null);
    try {
      const { added } = await addAssetsToCollection(option.id, assetIds);
      setMessage(
        added === 0
          ? `Already in “${option.name}”.`
          : `Added ${added} to “${option.name}”.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add to the collection.");
    }
    setPendingId(null);
  }

  return (
    <div ref={rootRef} className={styles.barAnchor}>
      <button
        type="button"
        className={styles.barBtn}
        aria-expanded={open}
        aria-haspopup="true"
        onClick={() => {
          setOpen((v) => !v);
          setMessage(null);
          setError(null);
        }}
      >
        Add to collection
      </button>

      {open && (
        <div className={styles.pop} role="menu" aria-label="Add to collection">
          <div className={styles.popHead}>Add to collection</div>
          {error !== null && <p className={`${styles.popMsg} ${styles.popError}`}>{error}</p>}
          {message !== null && <p className={styles.popMsg}>{message}</p>}
          {options === null && error === null ? (
            <p className={styles.popMsg}>Loading…</p>
          ) : options !== null && options.length === 0 ? (
            <p className={styles.popMsg}>
              No collections yet — create one on the Collections page.
            </p>
          ) : (
            options?.map((option) => (
              <button
                key={option.id}
                type="button"
                role="menuitem"
                className={styles.popItem}
                disabled={pendingId !== null}
                title={option.name}
                onClick={() => void pick(option)}
              >
                {pendingId === option.id ? "Adding…" : option.name}
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------------- */
/*  BatchBar                                                                 */
/* ------------------------------------------------------------------------- */

export function BatchBar() {
  const selected = useSelectedIds();
  const [downloadOpen, setDownloadOpen] = useState(false);

  if (selected.size === 0) return null;
  const assetIds = [...selected];

  return (
    <>
      <div className={styles.bar} role="toolbar" aria-label="Batch actions">
        <span className={styles.barCount}>
          {formatCount(assetIds.length)} selected
        </span>
        <span className={styles.barDivider} aria-hidden="true" />
        <AddToCollection assetIds={assetIds} />
        <button
          type="button"
          className={styles.barBtn}
          onClick={() => setDownloadOpen(true)}
        >
          Download
        </button>
        <span className={styles.barDivider} aria-hidden="true" />
        <button
          type="button"
          className={`${styles.barBtn} ${styles.barClear}`}
          onClick={clearSelection}
        >
          Clear
        </button>
      </div>

      <BatchDownloadDialog
        assetIds={assetIds}
        open={downloadOpen}
        onClose={() => setDownloadOpen(false)}
      />
    </>
  );
}

/* ------------------------------------------------------------------------- */
/*  CollectionDownloadAllButton — /collections/[id] "Download all"           */
/* ------------------------------------------------------------------------- */

export function CollectionDownloadAllButton({ assetIds }: { assetIds: string[] }) {
  const [open, setOpen] = useState(false);

  if (assetIds.length === 0) return null;

  return (
    <>
      <Button variant="ghost" onClick={() => setOpen(true)}>
        Download all ({formatCount(assetIds.length)})
      </Button>
      <BatchDownloadDialog
        assetIds={assetIds}
        open={open}
        onClose={() => setOpen(false)}
      />
    </>
  );
}
