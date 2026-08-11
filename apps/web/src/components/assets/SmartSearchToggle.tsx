"use client";

/**
 * SmartSearchToggle — the "AI search" pill (Task B1 semantic search).
 *
 * Mounted from app/media/page.tsx between the filter bar and the toolbar
 * (near the search box area — the header's ?q= form feeds the same URL).
 * Toggles `smart=1` in the /media searchParams; with `q` present the page
 * swaps tsvector ranking for CLIP semantic ranking (lib/assets/semantic.ts).
 * URL stays the single source of truth, same as FilterBar/Toolbar.
 *
 * While active, a subtle hint line explains the different query grammar:
 * describe what the image shows, not filename keywords.
 */

import { useRouter, useSearchParams } from "next/navigation";

import styles from "./SmartSearchToggle.module.css";

export function SmartSearchToggle({ active }: { active: boolean }) {
  const router = useRouter();
  const searchParams = useSearchParams();

  function toggle() {
    const params = new URLSearchParams(searchParams.toString());
    if (active) {
      params.delete("smart");
    } else {
      params.set("smart", "1");
    }
    // Ranking changes entirely → restart the result set (FilterBar policy).
    params.delete("page");
    params.delete("mediaId");
    const qs = params.toString();
    router.push(qs === "" ? "/media" : `/media?${qs}`, { scroll: false });
  }

  return (
    <div className={styles.row}>
      <button
        type="button"
        className={active ? `${styles.pill} ${styles.pillActive}` : styles.pill}
        aria-pressed={active}
        title={
          active
            ? "AI search is on — results ranked by visual similarity"
            : "Rank results by what the images show (CLIP semantic search)"
        }
        onClick={toggle}
      >
        <svg
          className={styles.spark}
          width="12"
          height="12"
          viewBox="0 0 12 12"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M6 1l1.2 3.1L10.5 5.3 7.2 6.5 6 9.8 4.8 6.5 1.5 5.3 4.8 4.1 6 1z"
            fill="currentColor"
          />
        </svg>
        AI search
      </button>
      {active && (
        <span className={styles.hint}>
          Describing what you see — e.g. &ldquo;open plan office with plants&rdquo;
        </span>
      )}
    </div>
  );
}
