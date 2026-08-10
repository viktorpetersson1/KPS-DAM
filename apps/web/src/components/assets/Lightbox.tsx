"use client";

/**
 * Lightbox — the ?mediaId= full-screen asset overlay (Task B1, Bynder
 * parity): dark navy ground, large preview left, white info panel right
 * (title · metaproperty values · tags · dates · uploader), "Available files"
 * list (renditions download directly; the ORIGINAL goes through the
 * download-reason dialog), prev/next arrows over the current result set,
 * close drops the mediaId param.
 *
 * All data arrives precomputed+serialized (AssetDetail from queries.ts);
 * this component only handles presentation, keyboard nav and scroll lock.
 * Navigation is URL-first (Links / router.push with scroll:false) so
 * back/forward and deep links behave exactly like Bynder's.
 */

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect } from "react";

import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import type { AssetDetail } from "@/lib/assets/types";

import { DownloadOriginalDialog } from "./DownloadOriginalDialog";
import styles from "./assets.module.css";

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

  /* Keyboard: Esc closes, arrows walk the current result page. */
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      // Don't hijack keys while the reason dialog (or any form field) is up.
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.closest("dialog") !== null ||
          ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
      ) {
        return;
      }
      if (event.key === "Escape") {
        router.push(closeHref, { scroll: false });
      } else if (event.key === "ArrowLeft" && prevHref !== null) {
        router.push(prevHref, { scroll: false });
      } else if (event.key === "ArrowRight" && nextHref !== null) {
        router.push(nextHref, { scroll: false });
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [router, closeHref, prevHref, nextHref]);

  /* Lock the grid behind the overlay while open. */
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, []);

  const original = {
    label: "Original",
    meta: [detail.ext, detail.bytesLabel, detail.dimensionsLabel]
      .filter((v): v is string => v !== null)
      .join(" · "),
  };

  const metaRows: [string, string][] = [];
  metaRows.push(["Company", detail.companyLabel]);
  metaRows.push(["Type", detail.typeLabel]);
  if (detail.subtypeLabel !== null) metaRows.push(["Sub-Type", detail.subtypeLabel]);
  if (detail.projectName !== null) metaRows.push(["Project", detail.projectName]);
  if (detail.campaignName !== null) metaRows.push(["Campaign", detail.campaignName]);
  if (detail.locationName !== null) metaRows.push(["Location", detail.locationName]);
  if (detail.year !== null) metaRows.push(["Year", String(detail.year)]);
  if (detail.termsLabel !== null) metaRows.push(["Terms of use", detail.termsLabel]);
  if (detail.dimensionsLabel !== null) metaRows.push(["Dimensions", detail.dimensionsLabel]);
  if (detail.durationLabel !== null) metaRows.push(["Duration", detail.durationLabel]);
  if (detail.pages !== null) metaRows.push(["Pages", String(detail.pages)]);
  metaRows.push(["Size", detail.bytesLabel]);
  metaRows.push([
    "Uploaded",
    detail.uploaderName !== null
      ? `${detail.uploadedAtLabel} by ${detail.uploaderName}`
      : detail.uploadedAtLabel,
  ]);
  if (detail.updatedAtLabel !== detail.uploadedAtLabel) {
    metaRows.push(["Updated", detail.updatedAtLabel]);
  }

  return (
    <div className={styles.lightbox} role="dialog" aria-modal="true" aria-label={detail.title}>
      <div
        className={styles.stage}
        onClick={(event) => {
          // Clicking the dark ground (not the media) closes — Bynder behavior.
          if (event.target === event.currentTarget) {
            router.push(closeHref, { scroll: false });
          }
        }}
      >
        <Link
          href={closeHref}
          scroll={false}
          className={styles.lbClose}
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

        {prevHref !== null && (
          <Link
            href={prevHref}
            scroll={false}
            className={`${styles.lbArrow} ${styles.lbArrowPrev}`}
            aria-label="Previous asset"
          >
            <ArrowIcon direction="left" />
          </Link>
        )}

        {detail.isVideo && detail.videoUrl !== null ? (
          <video
            className={styles.stageMedia}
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
          <img className={styles.stageMedia} src={detail.previewImageUrl} alt={detail.title} />
        ) : (
          <div className={styles.stagePlaceholder}>
            <Badge variant="navy">{detail.ext}</Badge>
            <span>No preview available yet</span>
          </div>
        )}

        {nextHref !== null && (
          <Link
            href={nextHref}
            scroll={false}
            className={`${styles.lbArrow} ${styles.lbArrowNext}`}
            aria-label="Next asset"
          >
            <ArrowIcon direction="right" />
          </Link>
        )}
      </div>

      <aside className={styles.panel}>
        <h2 className={styles.lbTitle}>{detail.title}</h2>
        <div className={styles.lbFilename}>{detail.originalFilename}</div>

        {detail.description !== null && detail.description !== "" && (
          <>
            <h3 className={styles.sectionHead}>Description</h3>
            <p className={styles.desc}>{detail.description}</p>
          </>
        )}

        <h3 className={styles.sectionHead}>Details</h3>
        <dl className={styles.metaList}>
          {metaRows.map(([label, value]) => (
            <FragmentRow key={label} label={label} value={value} />
          ))}
        </dl>

        {detail.tags.length > 0 && (
          <>
            <h3 className={styles.sectionHead}>Tags</h3>
            <div className={styles.tagRow}>
              {detail.tags.map((tag) => (
                <Badge key={tag}>{tag}</Badge>
              ))}
            </div>
          </>
        )}

        <h3 className={styles.sectionHead}>Available files</h3>
        <ul className={styles.fileList}>
          <li className={styles.fileRow}>
            <div className={styles.fileInfo}>
              <div className={styles.fileName}>{original.label}</div>
              <div className={styles.fileMeta}>{original.meta}</div>
            </div>
            {/* The one gated download: reason dialog → audit row → stream. */}
            <DownloadOriginalDialog assetId={detail.id} filename={detail.originalFilename} />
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
              {/* Plain <a>, not <Link>/Button-href: this is a file response,
                  and Next's client router must not intercept it. */}
              <a
                href={rendition.downloadUrl}
                className={`btn btn--ghost ${styles.fileBtn}`}
              >
                Download
              </a>
            </li>
          ))}
        </ul>
      </aside>
    </div>
  );
}

function FragmentRow({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </>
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
