"use client";

/**
 * Lightbox — the ?mediaId= full-screen asset overlay, rebuilt to the Bynder
 * structure captured in docs/design-reference/lightbox-spec.md.
 *
 * Anatomy (spec §Layout):
 *
 *   ┌─ stage column ───────────────────────┐ ┌─ working pane (floating card) ─┐
 *   │ header: title · ID · Share media ·   │ │ TAB BAR   Info · Edit · Versions│
 *   │         Add to collection            │ ├────────────────────────────────┤
 *   │ ‹  [ media ]  ›   (chevrons OUTSIDE) │ │ body — scrolls independently   │
 *   │ related assets strip                 │ ├────────────────────────────────┤
 *   └──────────────────────────────────────┘ │ ⬇ Download all files (n) PINNED│
 *                                            └────────────────────────────────┘
 *
 * Key behaviours
 * - Tabs: Info (inline-editable title/description + read-only rows), Edit
 *   (full taxonomy form, admin/contributor only), Versions (file history).
 *   The tab BODY scrolls; the download button is pinned to the pane's floor.
 * - Expand (⤢, spec §6): hides the pane and the related strip and gives the
 *   media the whole viewport. ✕ or Escape restores; prev/next keep working.
 * - Escape is two-stage: collapse an expanded stage first, close second.
 * - Editing goes through lib/assets/asset-edit-actions.ts, which re-checks the
 *   session role server-side; `canEdit` here is only a UI hint. After a save
 *   the action revalidates /media and this component calls router.refresh(),
 *   so the grid behind the overlay and the read-only rows agree again.
 *
 * Data: AssetDetail arrives precomputed from queries.ts (another zone's
 * contract, untouched). The extra pieces the pane needs — role, raw taxonomy
 * ids, EXIF author/date, version history — load client-side through server
 * actions, the same pattern PublicLinkSection and RelatedAssets already use.
 */

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { CopyButton } from "@/components/collections/CopyButton";
import { loadAssetPane, saveAssetText } from "@/lib/assets/asset-edit-actions";
import {
  PUBLIC_LINK_VARIANT_LABELS,
  type PublicLinkState,
} from "@/lib/assets/batch";
import {
  getPublicLinkStatus,
  mintPublicLink,
  revokePublicLink,
} from "@/lib/assets/public-links-actions";
import type { AssetDetail } from "@/lib/assets/types";

import { BatchDownloadDialog } from "./BatchBar";
import { CropTool } from "./CropTool";
import { DownloadOriginalDialog } from "./DownloadOriginalDialog";
import { RelatedAssets } from "./RelatedAssets";
import { EditPane } from "./panes/EditPane";
import { AddToCollectionButton, ShareMediaButton } from "./panes/HeaderActions";
import { InfoPane } from "./panes/InfoPane";
import { VersionsPane } from "./panes/VersionsPane";
import {
  PANE_TABS,
  PANE_TAB_LABELS,
  type AssetPaneData,
  type PaneTab,
} from "./panes/pane-types";
import styles from "./assets.module.css";
import batchStyles from "./batch.module.css";
import lb from "./lightbox.module.css";

export function Lightbox({
  detail,
  closeHref,
  prevHref,
  nextHref,
}: {
  detail: AssetDetail;
  closeHref: string;
  prevHref: string | null;
  nextHref: string | null;
}) {
  const router = useRouter();
  const [tab, setTab] = useState<PaneTab>("info");
  const [expanded, setExpanded] = useState(false);
  const [pane, setPane] = useState<AssetPaneData | null>(null);
  const [downloadAllOpen, setDownloadAllOpen] = useState(false);

  /* Role + the rows AssetDetail does not carry (EXIF author, capture date)
     and the raw taxonomy ids the Edit form binds to. */
  useEffect(() => {
    let alive = true;
    setPane(null);
    loadAssetPane(detail.id)
      .then((result) => {
        if (alive && result.ok) setPane(result.data);
      })
      .catch(() => {
        /* A failed pane read degrades to read-only — never a broken overlay. */
      });
    return () => {
      alive = false;
    };
  }, [detail.id]);

  /* Keyboard: Escape collapses an expanded stage, else closes; arrows walk
     the current result page (and keep working while expanded). */
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      // Never hijack keys inside a dialog or a form field.
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.closest("dialog") !== null ||
          ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
      ) {
        return;
      }
      if (event.key === "Escape") {
        if (expanded) {
          setExpanded(false);
        } else {
          router.push(closeHref, { scroll: false });
        }
      } else if (event.key === "ArrowLeft" && prevHref !== null) {
        router.push(prevHref, { scroll: false });
      } else if (event.key === "ArrowRight" && nextHref !== null) {
        router.push(nextHref, { scroll: false });
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [router, closeHref, prevHref, nextHref, expanded]);

  /* Lock the grid behind the overlay while open. */
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, []);

  /**
   * Sibling deep-link: swap ?mediaId= while KEEPING the caller's filters.
   * closeHref is the same /media URL with mediaId already stripped, so it is
   * the right base — the related strip must not silently reset the result set
   * the prev/next arrows walk.
   */
  const hrefForAsset = useCallback(
    (id: string): string => {
      const [path, query] = closeHref.split("?");
      const params = new URLSearchParams(query ?? "");
      params.set("mediaId", id);
      return `${path}?${params.toString()}`;
    },
    [closeHref],
  );

  /* Inline Info-tab saves. The action revalidates /media; refresh() pulls the
     new AssetDetail so every read-only row settles on persisted truth. */
  const onSaveTitle = useCallback(
    async (next: string) => {
      const result = await saveAssetText({ assetId: detail.id, title: next });
      if (result.ok) router.refresh();
      return result.ok ? ({ ok: true } as const) : ({ ok: false, error: result.error } as const);
    },
    [detail.id, router],
  );

  const onSaveDescription = useCallback(
    async (next: string) => {
      const result = await saveAssetText({ assetId: detail.id, description: next });
      if (result.ok) router.refresh();
      return result.ok ? ({ ok: true } as const) : ({ ok: false, error: result.error } as const);
    },
    [detail.id, router],
  );

  /* Every deliverable the "Available files" list offers — original + each
     rendition. This is the (n) in the pinned download button. */
  const fileCount = detail.renditions.length + 1;
  const shortId = detail.id.replace(/-/g, "").slice(0, 12).toUpperCase();

  return (
    <div
      className={`${styles.lightbox} ${lb.root}`}
      data-expanded={expanded ? "true" : "false"}
      role="dialog"
      aria-modal="true"
      aria-label={detail.title}
    >
      <div className={lb.stageColumn}>
        {/* ---- header row: title · ID · Share media · Add to collection ---- */}
        <header className={lb.head}>
          <h2 className={lb.headTitle}>{detail.title}</h2>
          <div className={lb.headRow}>
            <span className={lb.headId} title={detail.id}>
              ID {shortId}
            </span>
            <ShareMediaButton shareUrl={absoluteHref(hrefForAsset(detail.id))} title={detail.title} />
            <AddToCollectionButton assetId={detail.id} />
          </div>
        </header>

        {/* ---- media, with the chevrons OUTSIDE it ------------------------- */}
        <div className={lb.stageRow}>
          <div className={lb.chevSlot}>
            {prevHref !== null && (
              <Link
                href={prevHref}
                scroll={false}
                className={lb.chev}
                aria-label="Previous asset"
              >
                <ArrowIcon direction="left" />
              </Link>
            )}
          </div>

          <div
            className={lb.stage}
            onClick={(event) => {
              // Clicking the dark ground (not the media) closes — Bynder behavior.
              if (event.target === event.currentTarget) {
                router.push(closeHref, { scroll: false });
              }
            }}
          >
            {detail.isVideo && detail.videoUrl !== null ? (
              <video
                className={lb.media}
                controls
                src={detail.videoUrl}
                poster={detail.posterUrl ?? undefined}
              />
            ) : detail.isAudio && detail.audioUrl !== null ? (
              <div className={styles.stageAudio}>
                {detail.waveformUrl !== null && (
                  <img src={detail.waveformUrl} alt="" aria-hidden="true" />
                )}
                <audio controls src={detail.audioUrl} />
              </div>
            ) : detail.previewImageUrl !== null ? (
              <img className={lb.media} src={detail.previewImageUrl} alt={detail.title} />
            ) : (
              <div className={styles.stagePlaceholder}>
                <Badge variant="navy">{detail.ext}</Badge>
                <span>No preview available yet</span>
              </div>
            )}
          </div>

          <div className={lb.chevSlot}>
            {nextHref !== null && (
              <Link
                href={nextHref}
                scroll={false}
                className={lb.chev}
                aria-label="Next asset"
              >
                <ArrowIcon direction="right" />
              </Link>
            )}
          </div>
        </div>

        {/* GAP 2 — ranked siblings. Hidden while expanded (spec §6: the media
            takes the whole viewport), rendered otherwise. */}
        {!expanded && <RelatedAssets assetId={detail.id} hrefForAsset={hrefForAsset} />}
      </div>

      {/* ---- the working pane (floating rounded card) --------------------- */}
      <aside className={lb.pane} hidden={expanded}>
        <div className={lb.tabBar} role="tablist" aria-label="Asset details">
          {PANE_TABS.map((key) => (
            <button
              key={key}
              type="button"
              role="tab"
              id={`kps-tab-${key}`}
              aria-selected={tab === key}
              aria-controls={`kps-tabpanel-${key}`}
              className={`${lb.tab} ${tab === key ? lb.tabActive : ""}`}
              onClick={() => setTab(key)}
            >
              <TabIcon tab={key} />
              {PANE_TAB_LABELS[key]}
            </button>
          ))}
        </div>

        <div
          className={lb.paneBody}
          role="tabpanel"
          id={`kps-tabpanel-${tab}`}
          aria-labelledby={`kps-tab-${tab}`}
          tabIndex={0}
        >
          {tab === "info" && (
            <InfoPane
              detail={detail}
              pane={pane}
              onSaveTitle={onSaveTitle}
              onSaveDescription={onSaveDescription}
              extras={
                <>
                  <h3 className={lb.paneHead}>Available files</h3>
                  <ul className={styles.fileList}>
                    <li className={styles.fileRow}>
                      <div className={styles.fileInfo}>
                        <div className={styles.fileName}>Original</div>
                        <div className={styles.fileMeta}>
                          {[detail.ext, detail.bytesLabel, detail.dimensionsLabel]
                            .filter((v): v is string => v !== null)
                            .join(" · ")}
                        </div>
                      </div>
                      {/* The one gated download: reason dialog → audit row → stream. */}
                      <DownloadOriginalDialog
                        assetId={detail.id}
                        filename={detail.originalFilename}
                      />
                    </li>
                    {detail.renditions.map((rendition) => (
                      <li key={rendition.kind} className={styles.fileRow}>
                        <div className={styles.fileInfo}>
                          <div className={styles.fileName}>{rendition.label}</div>
                          <div className={styles.fileMeta}>
                            {[
                              rendition.bytesLabel,
                              rendition.width !== null && rendition.height !== null
                                ? `${rendition.width} × ${rendition.height}px`
                                : null,
                            ]
                              .filter((v) => v !== null)
                              .join(" · ")}
                          </div>
                        </div>
                        {/* Plain <a>, not <Link>/Button-href: this is a file
                            response, and the client router must not catch it. */}
                        <a
                          href={rendition.downloadUrl}
                          className={`btn btn--ghost ${styles.fileBtn}`}
                        >
                          Download
                        </a>
                      </li>
                    ))}
                  </ul>

                  {/* GAP 3 — crop / extend canvas. Images only: the route
                      refuses any other mime, so offering it would be a dead end. */}
                  {detail.mime.startsWith("image/") && (
                    <>
                      <h3 className={lb.paneHead}>Crop</h3>
                      <p className={lb.toolHint}>
                        Cut a region out of the original, or extend the canvas
                        with a brand fill, and download it as JPG, PNG or WebP.
                      </p>
                      <CropTool assetId={detail.id} />
                    </>
                  )}

                  <PublicLinkSection assetId={detail.id} title={detail.title} />
                </>
              }
            />
          )}

          {tab === "edit" && (
            <EditPane
              assetId={detail.id}
              pane={pane}
              onSaved={(values) => {
                // Persisted values are the new baseline for both tabs, and the
                // grid behind the overlay needs the fresh row.
                setPane((prev) => (prev === null ? prev : { ...prev, values }));
                router.refresh();
              }}
            />
          )}

          {tab === "versions" && <VersionsPane assetId={detail.id} />}
        </div>

        {/* Pinned floor — always visible, never scrolls away (spec §1). */}
        <div className={lb.paneFoot}>
          <button
            type="button"
            className={lb.downloadAll}
            onClick={() => setDownloadAllOpen(true)}
          >
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="M8 2.5v8m0 0L4.8 7.3M8 10.5l3.2-3.2M2.5 13h11"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            Download all files ({fileCount})
          </button>
        </div>
      </aside>

      {/* ---- overlay controls: expand + close ---------------------------- */}
      <div className={lb.topRight}>
        <button
          type="button"
          className={lb.iconBtn}
          aria-pressed={expanded}
          aria-label={expanded ? "Exit full screen" : "Expand to full screen"}
          title={expanded ? "Exit full screen" : "Expand"}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? <CollapseIcon /> : <ExpandIcon />}
        </button>
        <Link
          href={closeHref}
          scroll={false}
          className={lb.iconBtn}
          aria-label="Close preview"
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
              d="M3 3l10 10M13 3L3 13"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
        </Link>
      </div>

      {/* Zip of this asset's files, through the same reason-audited endpoint
          the batch bar uses (one asset id instead of a selection). */}
      <BatchDownloadDialog
        assetIds={[detail.id]}
        open={downloadAllOpen}
        onClose={() => setDownloadAllOpen(false)}
      />
    </div>
  );
}

/** Absolute URL for the share popover (client-only; falls back to the path). */
function absoluteHref(href: string): string {
  if (typeof window === "undefined") return href;
  return new URL(href, window.location.origin).toString();
}

/**
 * "Public link" section (Task A2 — Bynder link-to-file parity). Rendered for
 * admin/contributor only: the status server action returns canManage:false
 * for viewers and the section stays hidden. Mint/revoke toggle, copyable
 * /f/{publicId}/{variant} URLs per available variant, and an <img> embed
 * snippet. State loads client-side because the lightbox's server data
 * contract (AssetDetail, another zone) stays untouched.
 */
function PublicLinkSection({ assetId, title }: { assetId: string; title: string }) {
  const [state, setState] = useState<PublicLinkState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setState(null);
    setError(null);
    getPublicLinkStatus(assetId)
      .then((s) => {
        if (alive) setState(s);
      })
      .catch(() => {
        /* status is a nicety — a failed load just hides the section */
      });
    return () => {
      alive = false;
    };
  }, [assetId]);

  if (state === null || !state.canManage) return null;

  // Effect-gated: state is null during SSR/hydration, so window exists here.
  const origin = window.location.origin;

  async function toggle() {
    setBusy(true);
    setError(null);
    const result = state?.enabled
      ? await revokePublicLink(assetId)
      : await mintPublicLink(assetId);
    if (!result.ok) {
      setError(result.error);
    } else {
      // Re-read for the fresh variant list (mint) / cleared state (revoke).
      setState(await getPublicLinkStatus(assetId).catch(() => null));
    }
    setBusy(false);
  }

  const publicUrl = (variant: string) => `${origin}/f/${state.publicId}/${variant}`;
  const embedVariant = state.variants.includes("preview")
    ? "preview"
    : state.variants.find((v) => v !== "original");
  const embedSnippet =
    embedVariant !== undefined
      ? `<img src="${publicUrl(embedVariant)}" alt="${title.replace(/"/g, "&quot;")}" />`
      : null;

  return (
    <>
      <h3 className={lb.paneHead}>Public link</h3>
      {state.enabled && state.publicId !== null ? (
        <>
          <p className={batchStyles.plHint}>
            Live — anyone with these links can view the file without signing
            in (including the original). Revoking kills them permanently.
          </p>
          {state.variants.map((variant) => (
            <div key={variant} className={batchStyles.plRow}>
              <span className={batchStyles.plLabel}>
                {PUBLIC_LINK_VARIANT_LABELS[variant]}
              </span>
              <span className={batchStyles.plUrl} title={publicUrl(variant)}>
                {publicUrl(variant)}
              </span>
              <span className={batchStyles.plCopy}>
                <CopyButton value={publicUrl(variant)} />
              </span>
            </div>
          ))}
          {embedSnippet !== null && (
            <>
              <h3 className={lb.paneHead}>Embed</h3>
              <code className={batchStyles.plEmbed}>{embedSnippet}</code>
              <CopyButton value={embedSnippet} />
            </>
          )}
          <div className={batchStyles.plActions}>
            <Button variant="ghost" disabled={busy} onClick={() => void toggle()}>
              {busy ? "Working…" : "Revoke public link"}
            </Button>
          </div>
        </>
      ) : (
        <>
          <p className={batchStyles.plHint}>
            Create a permanent public URL for this file — for email
            signatures, the website, or client embeds. No sign-in required;
            the original is included.
          </p>
          <div className={batchStyles.plActions}>
            <Button variant="primary" disabled={busy} onClick={() => void toggle()}>
              {busy ? "Working…" : "Create public link"}
            </Button>
          </div>
        </>
      )}
      {error !== null && <p className={batchStyles.plError}>{error}</p>}
    </>
  );
}

/* -------------------------------------------------------------------------- */
/*  Icons                                                                     */
/* -------------------------------------------------------------------------- */

function TabIcon({ tab }: { tab: PaneTab }) {
  if (tab === "info") {
    return (
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <circle cx="8" cy="8" r="6.25" stroke="currentColor" strokeWidth="1.3" />
        <path d="M8 7.2v4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        <circle cx="8" cy="4.9" r="0.85" fill="currentColor" />
      </svg>
    );
  }
  if (tab === "edit") {
    return (
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M11.1 2.6a1.4 1.4 0 0 1 2 2L6 11.7l-2.7.7.7-2.7 7.1-7.1Z"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="5.2" y="2.2" width="8.6" height="8.6" rx="1.3" stroke="currentColor" strokeWidth="1.3" />
      <path
        d="M10.8 13.8H3.5a1.3 1.3 0 0 1-1.3-1.3V5.2"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
    </svg>
  );
}

function ExpandIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M9.5 2.5H13.5V6.5M6.5 13.5H2.5V9.5M13.5 2.5 9.2 6.8M2.5 13.5l4.3-4.3"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function CollapseIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M13 3.5H9.5V7M3 12.5h3.5V9M9.5 6.5 13.5 2.5M6.5 9.5 2.5 13.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function ArrowIcon({ direction }: { direction: "left" | "right" }) {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      {direction === "left" ? (
        <path
          d="M11.5 3.5 6 9l5.5 5.5"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : (
        <path
          d="M6.5 3.5 12 9l-5.5 5.5"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
}
