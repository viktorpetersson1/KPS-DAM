"use client";

/**
 * Document viewer + its hover trigger — lightbox spec §5.
 *
 *   hover the media of a PDF/PPTX/DOCX asset
 *        ↓
 *   ┌ centred dark pill ────────┐
 *   │ 👁  Preview document      │   ← <PreviewDocumentPill/>
 *   └───────────────────────────┘
 *        ↓ click
 *   ┌ full-viewport <dialog> ───────────────────────────────────────┐
 *   │ Name .PDF   ‹ [3] of 93 ›  │ − 125% + Fit │ ⬇ Download  ✕     │
 *   ├───────────────────────────────────────────────────────────────┤
 *   │                  paged document                               │
 *   ├───────────────────────────────────────────────────────────────┤
 *   │ ← → pages · + − zoom · 0 fit · Esc close                      │
 *   └───────────────────────────────────────────────────────────────┘
 *
 * NO new dependency, and no client-side PDF library: the paged view is the
 * browser's OWN pdf engine driven through PDF Open Parameters on the iframe
 * fragment (`#page=N&zoom=125` / `#view=FitH`). Chrome (pdfium) and Firefox
 * (pdf.js) both honour these, so page/zoom commands cost nothing and stay in
 * step with whatever the engine renders.
 *
 * Source resolution lives server-side in lib/assets/versions.ts:
 *   pdf_preview rendition → else the original when it is itself a PDF → else
 *   the best raster we have (large → preview → thumb), rendered as a single
 *   page with navigation disabled.
 *
 * The original-PDF path is session-gated AND writes a download_events row per
 * fetch, so it is buffered ONCE into a blob URL; every subsequent page or zoom
 * command re-points the iframe at the blob, never at the audited route.
 *
 * Mounting contract for the pane agent:
 *   <PreviewDocumentPill mime={detail.mime} filename={detail.originalFilename}
 *                        onOpen={() => setDocOpen(true)} />   ← inside the media box
 *   <DocumentViewer assetId={detail.id} open={docOpen}
 *                   onClose={() => setDocOpen(false)} />
 * or simply <DocumentPreview assetId mime filename /> for both, self-wired.
 */

import { useCallback, useEffect, useRef, useState } from "react";

import { loadDocumentSource } from "@/lib/assets/version-actions";
import type { DocumentSource } from "@/lib/assets/versions";

import styles from "./versions.module.css";

/* -------------------------------------------------------------------------- */
/*  Is this a document? (client mirror of isDocumentMime in versions.ts)      */
/* -------------------------------------------------------------------------- */

const DOCUMENT_MIMES = new Set([
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.openxmlformats-officedocument.presentationml.slideshow",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/msword",
  "application/vnd.ms-powerpoint",
]);

const DOCUMENT_EXTENSIONS = ["pdf", "pptx", "ppsx", "potx", "docx", "doc", "ppt"];

/**
 * Does this asset get the "Preview document" pill? Deliberately duplicated
 * from lib/assets/versions.ts (server-only module — importing it here would
 * drag drizzle into the client bundle). Keep the two lists in step.
 */
export function isDocumentAsset(mime: string, filename: string): boolean {
  if (DOCUMENT_MIMES.has(mime.trim().toLowerCase())) return true;
  const dot = filename.lastIndexOf(".");
  const ext = dot > 0 ? filename.slice(dot + 1).toLowerCase() : "";
  return DOCUMENT_EXTENSIONS.includes(ext);
}

/* -------------------------------------------------------------------------- */
/*  The hover pill                                                            */
/* -------------------------------------------------------------------------- */

/**
 * Centred dark pill over the media. Renders nothing for non-documents, so the
 * caller can mount it unconditionally.
 *
 * It is an absolutely-positioned, click-THROUGH layer (`pointer-events:none`)
 * with only the pill itself interactive — the lightbox's close-on-ground click
 * and its chevrons keep working underneath. Hover is read off the parent
 * element rather than CSS, because the media box belongs to another zone's
 * stylesheet; if that parent is `position: static` it is promoted to
 * `relative` for the component's lifetime and restored on unmount.
 */
export function PreviewDocumentPill({
  mime,
  filename,
  onOpen,
  label = "Preview document",
}: {
  mime: string;
  filename: string;
  onOpen: () => void;
  label?: string;
}) {
  const layerRef = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState(false);
  /** Touch/pen: there is no hover, so the pill is permanently visible. */
  const [alwaysVisible, setAlwaysVisible] = useState(false);

  const isDocument = isDocumentAsset(mime, filename);

  useEffect(() => {
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      setAlwaysVisible(window.matchMedia("(hover: none)").matches);
    }
  }, []);

  useEffect(() => {
    if (!isDocument) return;
    const host = layerRef.current?.parentElement ?? null;
    if (host === null) return;

    const wasStatic = window.getComputedStyle(host).position === "static";
    const previousInline = host.style.position;
    if (wasStatic) host.style.position = "relative";

    const enter = () => setHovered(true);
    const leave = () => setHovered(false);
    host.addEventListener("mouseenter", enter);
    host.addEventListener("mouseleave", leave);
    host.addEventListener("focusin", enter);
    host.addEventListener("focusout", leave);

    return () => {
      host.removeEventListener("mouseenter", enter);
      host.removeEventListener("mouseleave", leave);
      host.removeEventListener("focusin", enter);
      host.removeEventListener("focusout", leave);
      if (wasStatic) host.style.position = previousInline;
    };
  }, [isDocument]);

  if (!isDocument) return null;

  const visible = hovered || alwaysVisible;

  return (
    <div className={styles.pillLayer} ref={layerRef}>
      <button
        type="button"
        className={`${styles.pill} ${visible ? styles.pillVisible : ""}`}
        /* Hidden from the tab order while invisible would strand keyboard
           users; instead focus makes it visible (see .pill:focus-visible). */
        onClick={(event) => {
          event.stopPropagation();
          onOpen();
        }}
      >
        <EyeIcon />
        {label}
      </button>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*  Zoom model                                                                */
/* -------------------------------------------------------------------------- */

/** Discrete zoom stops — matches what a PDF engine's own control offers. */
const ZOOM_STEPS = [50, 75, 100, 125, 150, 200, 300, 400] as const;
const MIN_ZOOM = ZOOM_STEPS[0];
const MAX_ZOOM = ZOOM_STEPS[ZOOM_STEPS.length - 1];

type Zoom = number | "fit";

function zoomIn(current: Zoom): Zoom {
  const value = current === "fit" ? 100 : current;
  return ZOOM_STEPS.find((step) => step > value) ?? MAX_ZOOM;
}

function zoomOut(current: Zoom): Zoom {
  const value = current === "fit" ? 100 : current;
  return [...ZOOM_STEPS].reverse().find((step) => step < value) ?? MIN_ZOOM;
}

/**
 * PDF Open Parameters on the iframe fragment. `view=FitH` and `zoom` are
 * mutually exclusive, so exactly one is emitted. `toolbar/navpanes/statusbar`
 * suppress the engine's own chrome — our toolbar is the single control surface.
 */
function pdfSrc(base: string, page: number, zoom: Zoom): string {
  const params = [
    "toolbar=0",
    "navpanes=0",
    "statusbar=0",
    `page=${page}`,
    zoom === "fit" ? "view=FitH" : `zoom=${zoom}`,
  ];
  return `${base}#${params.join("&")}`;
}

/* -------------------------------------------------------------------------- */
/*  The viewer                                                                */
/* -------------------------------------------------------------------------- */

export function DocumentViewer({
  assetId,
  open,
  onClose,
}: {
  assetId: string;
  open: boolean;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [source, setSource] = useState<DocumentSource | null>(null);
  const [page, setPage] = useState(1);
  const [pageDraft, setPageDraft] = useState("1");
  const [zoom, setZoom] = useState<Zoom>("fit");
  /** Buffered original PDF (see the header note on the audit trail). */
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [blobError, setBlobError] = useState<string | null>(null);
  const [naturalWidth, setNaturalWidth] = useState<number | null>(null);

  /* ---- drive the native dialog from the `open` prop ---- */
  useEffect(() => {
    const element = dialogRef.current;
    if (element === null) return;
    if (open && !element.open) element.showModal();
    if (!open && element.open) element.close();
  }, [open]);

  /**
   * Every close path funnels through here, and the owner is ALWAYS told.
   *
   * The failure this guards against is one-way: if the element closes but the
   * parent's `open` stays true, the next click on the pill is a no-op setState
   * and the viewer can never be reopened. So we listen for the native `close`
   * AND `cancel` events (the spec route, covering Escape and any UA dismissal)
   * and additionally drive `requestClose()` straight from our own ✕ button and
   * Escape handler, rather than closing the element and waiting for an event
   * to come back. Both `element.close()` and `onClose()` are idempotent, so
   * the overlap costs nothing.
   *
   * The ref indirection keeps the subscription stable across the inline arrow
   * callbacks callers naturally pass.
   */
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const requestClose = useCallback(() => {
    const element = dialogRef.current;
    if (element !== null && element.open) element.close();
    onCloseRef.current();
  }, []);

  useEffect(() => {
    const element = dialogRef.current;
    if (element === null) return;
    const handle = () => onCloseRef.current();
    element.addEventListener("close", handle);
    element.addEventListener("cancel", handle);
    return () => {
      element.removeEventListener("close", handle);
      element.removeEventListener("cancel", handle);
    };
  }, []);

  /* ---- fresh state per opening ---- */
  useEffect(() => {
    if (!open) return;
    setPage(1);
    setPageDraft("1");
    setZoom("fit");
    setNaturalWidth(null);
  }, [open, assetId]);

  /* ---- resolve the source (only once the viewer is actually opened) ---- */
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setSource(null);
    setBlobError(null);
    loadDocumentSource(assetId)
      .then((result) => {
        if (!cancelled) setSource(result);
      })
      .catch(() => {
        if (!cancelled) setSource({ ok: false, reason: "Could not open this document." });
      });
    return () => {
      cancelled = true;
    };
  }, [open, assetId]);

  /* ---- buffer the audited original ONCE ---- */
  const bufferable =
    source !== null && source.ok && source.kind === "pdf" && source.pdfIsOriginal
      ? source.pdfUrl
      : null;

  useEffect(() => {
    if (bufferable === null) {
      setBlobUrl(null);
      return;
    }
    let cancelled = false;
    let created: string | null = null;
    fetch(bufferable, { credentials: "same-origin" })
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.blob();
      })
      .then((blob) => {
        if (cancelled) return;
        // Force the PDF content type: /api/files serves the original's stored
        // mime, but a mislabelled row would make the engine refuse to render.
        created = URL.createObjectURL(blob.type === "application/pdf" ? blob : new Blob([blob], { type: "application/pdf" }));
        setBlobUrl(created);
      })
      .catch(() => {
        if (!cancelled) setBlobError("Could not load this document's file.");
      });
    return () => {
      cancelled = true;
      if (created !== null) URL.revokeObjectURL(created);
      setBlobUrl(null);
    };
  }, [bufferable]);

  const pageCount = source !== null && source.ok ? source.pageCount : null;
  const paged = source !== null && source.ok && source.kind === "pdf";

  const goToPage = useCallback(
    (next: number) => {
      const clamped = Math.max(1, pageCount === null ? next : Math.min(next, pageCount));
      setPage(clamped);
      setPageDraft(String(clamped));
    },
    [pageCount],
  );

  /* ---- keyboard (the dialog owns Escape natively) ---- */
  function onKeyDown(event: React.KeyboardEvent<HTMLDialogElement>) {
    const target = event.target as HTMLElement | null;
    if (target !== null && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;

    let handled = true;
    if (event.key === "Escape") {
      // Own the dismissal rather than leaving it to the UA: this both
      // guarantees the owner hears about it and stops the lightbox's
      // document-level Escape from ALSO closing the whole overlay.
      requestClose();
    } else if (paged && (event.key === "ArrowRight" || event.key === "PageDown")) {
      goToPage(page + 1);
    } else if (paged && (event.key === "ArrowLeft" || event.key === "PageUp")) {
      goToPage(page - 1);
    } else if (event.key === "+" || event.key === "=") {
      setZoom(zoomIn(zoom));
    } else if (event.key === "-" || event.key === "_") {
      setZoom(zoomOut(zoom));
    } else if (event.key === "0") {
      setZoom("fit");
    } else {
      handled = false;
    }

    if (handled) {
      event.preventDefault();
      // Keep the lightbox's document-level arrow handler out of it, so paging
      // a document never also walks to the next asset.
      event.stopPropagation();
    }
  }

  const ok = source !== null && source.ok ? source : null;
  /* The blob stands in for the audited original once it has been fetched. */
  const pdfBase = ok === null ? null : ok.pdfIsOriginal ? blobUrl : ok.pdfUrl;

  const rasterStyle: React.CSSProperties =
    zoom === "fit"
      ? { maxWidth: "100%", maxHeight: "calc(100vh - 160px)", width: "auto", height: "auto" }
      : naturalWidth === null
        ? { transform: `scale(${zoom / 100})` }
        : { width: `${Math.round((naturalWidth * zoom) / 100)}px`, maxWidth: "none", height: "auto" };

  return (
    <dialog
      ref={dialogRef}
      className={styles.viewer}
      aria-label={ok === null ? "Document preview" : `${ok.title} — document preview`}
      onKeyDown={onKeyDown}
    >
      <div className={styles.viewerInner}>
        <div className={styles.bar}>
          <div className={styles.barTitle}>
            <h2 className={styles.barName}>{ok?.title ?? "Document"}</h2>
            {ok !== null && <span className={styles.barExt}>{ok.ext}</span>}
          </div>

          {/* ---- page navigation ---- */}
          <div className={styles.barGroup}>
            <button
              type="button"
              className={styles.barBtn}
              disabled={!paged || page <= 1}
              aria-label="Previous page"
              title="Previous page (←)"
              onClick={() => goToPage(page - 1)}
            >
              <Chevron direction="left" />
            </button>
            <input
              className={styles.pageInput}
              type="text"
              inputMode="numeric"
              value={pageDraft}
              disabled={!paged}
              aria-label="Page number"
              onChange={(event) => setPageDraft(event.currentTarget.value)}
              onBlur={() => {
                const parsed = Number.parseInt(pageDraft, 10);
                if (Number.isNaN(parsed)) setPageDraft(String(page));
                else goToPage(parsed);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
              }}
            />
            <span className={styles.pageReadout}>
              {pageCount === null ? "of ?" : `of ${pageCount}`}
            </span>
            <button
              type="button"
              className={styles.barBtn}
              disabled={!paged || (pageCount !== null && page >= pageCount)}
              aria-label="Next page"
              title="Next page (→)"
              onClick={() => goToPage(page + 1)}
            >
              <Chevron direction="right" />
            </button>
          </div>

          <span className={styles.barDivider} />

          {/* ---- zoom ---- */}
          <div className={styles.barGroup}>
            <button
              type="button"
              className={styles.barBtn}
              aria-label="Zoom out"
              title="Zoom out (−)"
              disabled={zoom !== "fit" && zoom <= MIN_ZOOM}
              onClick={() => setZoom(zoomOut(zoom))}
            >
              −
            </button>
            <span className={styles.zoomReadout}>{zoom === "fit" ? "Fit" : `${zoom}%`}</span>
            <button
              type="button"
              className={styles.barBtn}
              aria-label="Zoom in"
              title="Zoom in (+)"
              disabled={zoom !== "fit" && zoom >= MAX_ZOOM}
              onClick={() => setZoom(zoomIn(zoom))}
            >
              +
            </button>
            <button
              type="button"
              className={styles.barBtn}
              aria-pressed={zoom === "fit"}
              title="Fit to width (0)"
              onClick={() => setZoom("fit")}
            >
              Fit
            </button>
          </div>

          <span className={styles.barDivider} />

          {/* ---- download + close ---- */}
          <div className={styles.barGroup}>
            {ok !== null && (
              /* Plain <a>: a file response must not be caught by the router. */
              <a className={styles.barBtn} href={ok.downloadUrl} download={ok.filename}>
                <DownloadIcon />
                Download
              </a>
            )}
            <button
              type="button"
              className={styles.barBtn}
              aria-label="Close document preview"
              title="Close (Esc)"
              onClick={requestClose}
            >
              ✕
            </button>
          </div>
        </div>

        {/* ---- stage ---- */}
        <div className={styles.stage}>
          {source === null ? (
            <p className={styles.stageStatus}>Opening document…</p>
          ) : !source.ok ? (
            <p className={styles.stageStatus}>{source.reason}</p>
          ) : blobError !== null ? (
            <p className={styles.stageStatus}>{blobError}</p>
          ) : source.kind === "pdf" ? (
            pdfBase === null ? (
              <p className={styles.stageStatus}>Loading pages…</p>
            ) : (
              <iframe
                className={styles.frame}
                title={`${source.title} (page ${page})`}
                src={pdfSrc(pdfBase, page, zoom)}
              />
            )
          ) : source.imageUrl !== null ? (
            <div className={styles.rasterWrap}>
              <img
                className={styles.raster}
                src={source.imageUrl}
                alt={`${source.title} — rendered page`}
                style={rasterStyle}
                onLoad={(event) => setNaturalWidth(event.currentTarget.naturalWidth)}
              />
            </div>
          ) : (
            <p className={styles.stageStatus}>No preview has been generated yet.</p>
          )}
        </div>

        <p className={styles.hint}>
          {paged ? "← → pages · " : ""}+ − zoom · 0 fit to width · Esc close
          {ok !== null && !paged
            ? " — only the rendered first page exists for this format; download the file for the rest."
            : ""}
        </p>
      </div>
    </dialog>
  );
}

/* -------------------------------------------------------------------------- */
/*  Convenience wrapper: pill + viewer, self-wired                            */
/* -------------------------------------------------------------------------- */

/**
 * Drop-in for the media box: renders the hover pill and owns the viewer's
 * open state. Use this unless the caller needs to open the viewer from
 * somewhere else too (then mount the two pieces separately).
 */
export function DocumentPreview({
  assetId,
  mime,
  filename,
}: {
  assetId: string;
  mime: string;
  filename: string;
}) {
  const [open, setOpen] = useState(false);
  if (!isDocumentAsset(mime, filename)) return null;
  return (
    <>
      <PreviewDocumentPill mime={mime} filename={filename} onOpen={() => setOpen(true)} />
      <DocumentViewer assetId={assetId} open={open} onClose={() => setOpen(false)} />
    </>
  );
}

/* -------------------------------------------------------------------------- */
/*  Icons                                                                     */
/* -------------------------------------------------------------------------- */

function EyeIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M1.4 8s2.5-4.3 6.6-4.3S14.6 8 14.6 8s-2.5 4.3-6.6 4.3S1.4 8 1.4 8Z"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <circle cx="8" cy="8" r="1.9" stroke="currentColor" strokeWidth="1.2" />
    </svg>
  );
}

function DownloadIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M8 2.5v8m0 0L4.8 7.3M8 10.5l3.2-3.2M2.5 13h11"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function Chevron({ direction }: { direction: "left" | "right" }) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d={direction === "left" ? "M10 3 5 8l5 5" : "M6 3l5 5-5 5"}
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
