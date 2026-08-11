"use client";

/**
 * Search-within + sort controls for /collections (Task C, Bynder parity).
 *
 * URL-driven exactly like the asset bank's Toolbar: every control rewrites the
 * live URLSearchParams and pushes, so a filtered list is a shareable link and
 * the server components stay the single source of truth. Submitting the search
 * (Enter or the magnifier) sets ?q=; clearing removes it.
 */

import { useEffect, useState, type FormEvent } from "react";
import { useRouter, useSearchParams } from "next/navigation";

import { Select } from "@/components/ui/Select";
import {
  COLLECTION_SORT_KEYS,
  COLLECTION_SORT_LABELS,
  type CollectionSortDir,
  type CollectionSortKey,
} from "@/lib/collections/search-params";
import { cx } from "@/lib/design";

export function CollectionsToolbar({
  q,
  sort,
  dir,
  placeholder = "Search collections",
}: {
  q?: string;
  sort: CollectionSortKey;
  dir: CollectionSortDir;
  placeholder?: string;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [text, setText] = useState(q ?? "");

  /* Keep the field honest when the URL changes underneath us (back/forward,
     bucket switch — the sidebar links carry ?q= along). */
  useEffect(() => setText(q ?? ""), [q]);

  function push(params: URLSearchParams) {
    const qs = params.toString();
    router.push(qs === "" ? "/collections" : `/collections?${qs}`, { scroll: false });
  }

  function submitSearch(event: FormEvent) {
    event.preventDefault();
    const params = new URLSearchParams(searchParams.toString());
    const next = text.trim();
    if (next === "") params.delete("q");
    else params.set("q", next);
    push(params);
  }

  function clearSearch() {
    setText("");
    const params = new URLSearchParams(searchParams.toString());
    params.delete("q");
    push(params);
  }

  function setSort(next: CollectionSortKey) {
    const params = new URLSearchParams(searchParams.toString());
    params.set("sort", next);
    params.delete("dir"); // fall back to the sort's natural direction
    push(params);
  }

  function toggleDir() {
    const params = new URLSearchParams(searchParams.toString());
    params.set("dir", dir === "desc" ? "asc" : "desc");
    push(params);
  }

  return (
    <div className="col-controls">
      <form className="col-search" role="search" onSubmit={submitSearch}>
        <svg
          className="col-search__icon"
          width="14"
          height="14"
          viewBox="0 0 14 14"
          fill="none"
          aria-hidden="true"
        >
          <circle cx="6.2" cy="6.2" r="4.2" stroke="currentColor" strokeWidth="1.4" />
          <path
            d="M9.4 9.4 12 12"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
          />
        </svg>
        <input
          type="search"
          className="col-search__input"
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder={placeholder}
          aria-label={placeholder}
        />
        {q !== undefined && (
          <button
            type="button"
            className="col-search__clear"
            onClick={clearSearch}
            aria-label="Clear search"
            title="Clear search"
          >
            <svg width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden="true">
              <path
                d="M2 2l8 8M10 2L2 10"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </svg>
          </button>
        )}
      </form>

      <Select
        className="col-sort"
        aria-label="Sort by"
        value={sort}
        onChange={(event) => setSort(event.target.value as CollectionSortKey)}
      >
        {COLLECTION_SORT_KEYS.map((key) => (
          <option key={key} value={key}>
            {COLLECTION_SORT_LABELS[key]}
          </option>
        ))}
      </Select>

      <button
        type="button"
        className={cx("col-dir")}
        onClick={toggleDir}
        aria-label={`Sort direction: ${dir === "desc" ? "descending" : "ascending"} — toggle`}
        title={dir === "desc" ? "Descending" : "Ascending"}
      >
        {dir === "desc" ? (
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
    </div>
  );
}
