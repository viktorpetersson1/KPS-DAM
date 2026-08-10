"use client";

/**
 * Toolbar — "{n} Assets" · sort (Date added | Name + direction) · grid/list
 * view switch (Task B1). URL-driven like the FilterBar: every control
 * rewrites the live URLSearchParams and pushes. Sort changes reset the page
 * (ordering changed); the view switch keeps it.
 */

import { useRouter, useSearchParams } from "next/navigation";

import { Select } from "@/components/ui/Select";
import { formatCount } from "@/lib/assets/format";
import type { AssetFilters, SortKey, ViewMode } from "@/lib/assets/types";

import styles from "./assets.module.css";

export function Toolbar({ total, filters }: { total: number; filters: AssetFilters }) {
  const router = useRouter();
  const searchParams = useSearchParams();

  function push(params: URLSearchParams) {
    const qs = params.toString();
    router.push(qs === "" ? "/media" : `/media?${qs}`, { scroll: false });
  }

  function setSort(sort: SortKey) {
    const params = new URLSearchParams(searchParams.toString());
    // Explicit even when it equals the default: with ?q= present an explicit
    // sort is what disables relevance-first ordering (queries.ts).
    params.set("sort", sort);
    params.delete("dir"); // fall back to the sort's natural direction
    params.delete("page");
    push(params);
  }

  function toggleDir() {
    const params = new URLSearchParams(searchParams.toString());
    params.set("dir", filters.dir === "desc" ? "asc" : "desc");
    params.delete("page");
    push(params);
  }

  function setView(view: ViewMode) {
    const params = new URLSearchParams(searchParams.toString());
    if (view === "grid") {
      params.delete("view"); // grid is the default — keep URLs clean
    } else {
      params.set("view", view);
    }
    push(params);
  }

  return (
    <div className={styles.toolbar}>
      <span className={styles.toolbarCount}>
        {formatCount(total)} {total === 1 ? "Asset" : "Assets"}
      </span>

      <div className={styles.toolbarControls}>
        <Select
          className={styles.sortSelect}
          aria-label="Sort by"
          value={filters.sort}
          onChange={(event) => setSort(event.target.value as SortKey)}
        >
          <option value="added">Date added</option>
          <option value="name">Name</option>
        </Select>

        <button
          type="button"
          className={styles.iconToggle}
          aria-label={`Sort direction: ${
            filters.dir === "desc" ? "descending" : "ascending"
          } — toggle`}
          title={filters.dir === "desc" ? "Descending" : "Ascending"}
          onClick={toggleDir}
        >
          {filters.dir === "desc" ? (
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path
                d="M7 2.5v9m0 0L3.5 8M7 11.5 10.5 8"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          ) : (
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path
                d="M7 11.5v-9m0 0L3.5 6M7 2.5 10.5 6"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          )}
        </button>

        <button
          type="button"
          className={`${styles.iconToggle} ${
            filters.view === "grid" ? styles.iconToggleActive : ""
          }`}
          aria-label="Grid view"
          aria-pressed={filters.view === "grid"}
          title="Grid view"
          onClick={() => setView("grid")}
        >
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
            <rect x="1.5" y="1.5" width="4.5" height="4.5" rx="1" stroke="currentColor" strokeWidth="1.3" />
            <rect x="8" y="1.5" width="4.5" height="4.5" rx="1" stroke="currentColor" strokeWidth="1.3" />
            <rect x="1.5" y="8" width="4.5" height="4.5" rx="1" stroke="currentColor" strokeWidth="1.3" />
            <rect x="8" y="8" width="4.5" height="4.5" rx="1" stroke="currentColor" strokeWidth="1.3" />
          </svg>
        </button>

        <button
          type="button"
          className={`${styles.iconToggle} ${
            filters.view === "list" ? styles.iconToggleActive : ""
          }`}
          aria-label="List view"
          aria-pressed={filters.view === "list"}
          title="List view"
          onClick={() => setView("list")}
        >
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
            <path
              d="M1.5 3.5h11M1.5 7h11M1.5 10.5h11"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
        </button>
      </div>
    </div>
  );
}
