"use client";

/**
 * SavedFilters — the "Saved filters" control at the right end of the filter
 * bar (Task A1, Bynder parity).
 *
 * Dropdown panel with two sections:
 *   - my saved filters: click a name to apply it (router.push of the stored
 *     querystring — saved_filters.filters is the URL-state record, so
 *     applying is pure navigation), × to delete;
 *   - save the CURRENT filter set under a name (disabled while no filters
 *     are active). Same name overwrites (upsert per user).
 *
 * The saved list arrives as a prop (server-fetched in media/page.tsx via
 * listSavedFilters); mutations are server actions in
 * lib/assets/saved-filters-actions.ts which revalidate /media, so the list
 * refreshes without local cache juggling. Viewers may save too — saved
 * filters are personal, not content mutations.
 *
 * Styling: reuses the assets.module.css dropdown/panel vocabulary (that file
 * belongs to the B1 zone — read-only here) + a few inline layout tweaks.
 */

import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";

import { Badge } from "@/components/ui/Badge";
import { Input } from "@/components/ui/Input";
import {
  deleteSavedFilter,
  saveCurrentFilter,
} from "@/lib/assets/saved-filters-actions";
import {
  SAVEABLE_PARAM_KEYS,
  type SavedFilterItem,
} from "@/lib/assets/search-params";

import styles from "./assets.module.css";

/** Extract the saveable params (q + filters + sort/dir) from the live URL. */
function currentFilterParams(searchParams: URLSearchParams): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const key of SAVEABLE_PARAM_KEYS) {
    const values = searchParams
      .getAll(key)
      .flatMap((v) => v.split(","))
      .map((v) => v.trim())
      .filter((v) => v !== "");
    if (values.length > 0) out[key] = values;
  }
  return out;
}

export function SavedFilters({ saved }: { saved: SavedFilterItem[] }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const rootRef = useRef<HTMLDivElement>(null);

  /* Close on outside click / Escape — mirrors the FilterBar dropdowns. */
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

  const params = currentFilterParams(new URLSearchParams(searchParams.toString()));
  // sort/dir alone are not a filter worth saving.
  const canSave = Object.keys(params).some((k) => k !== "sort" && k !== "dir");

  function handleSave() {
    setError(null);
    startTransition(async () => {
      const result = await saveCurrentFilter(name, params);
      if (result.ok) {
        setName("");
      } else {
        setError(result.error);
      }
    });
  }

  function handleApply(item: SavedFilterItem) {
    setOpen(false);
    router.push(item.qs === "" ? "/media" : `/media?${item.qs}`, { scroll: false });
  }

  function handleDelete(id: string) {
    setError(null);
    startTransition(async () => {
      const result = await deleteSavedFilter(id);
      if (!result.ok) setError(result.error);
    });
  }

  return (
    <div ref={rootRef} className={styles.facet}>
      <button
        type="button"
        className={`${styles.facetBtn} ${open || saved.length > 0 ? styles.facetBtnActive : ""}`}
        aria-expanded={open}
        aria-haspopup="true"
        onClick={() => setOpen(!open)}
      >
        Saved filters
        {saved.length > 0 && <Badge variant="navy">{saved.length}</Badge>}
        <svg
          className={styles.facetChevron}
          width="10"
          height="10"
          viewBox="0 0 12 12"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M2.5 4.5 6 8l3.5-3.5"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>

      {open && (
        <div
          className={styles.panelPop}
          role="group"
          aria-label="Saved filters"
          style={{ left: "auto", right: 0, minWidth: 300 }}
        >
          {saved.length === 0 ? (
            <p className={styles.emptyOptions}>No saved filters yet.</p>
          ) : (
            saved.map((item) => (
              <div
                key={item.id}
                className={styles.optionRow}
                style={{ justifyContent: "space-between" }}
              >
                <button
                  type="button"
                  onClick={() => handleApply(item)}
                  title={`Apply “${item.name}”`}
                  style={{
                    border: "none",
                    background: "transparent",
                    padding: 0,
                    font: "inherit",
                    color: "inherit",
                    cursor: "pointer",
                    textAlign: "left",
                    flex: 1,
                    minWidth: 0,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {item.name}
                </button>
                <button
                  type="button"
                  className={styles.chipX}
                  aria-label={`Delete saved filter ${item.name}`}
                  disabled={isPending}
                  onClick={() => handleDelete(item.id)}
                >
                  <svg width="10" height="10" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                    <path
                      d="M2.5 2.5l7 7M9.5 2.5l-7 7"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                    />
                  </svg>
                </button>
              </div>
            ))
          )}

          <div
            style={{
              borderTop: "1px solid var(--border)",
              marginTop: 6,
              padding: "10px 10px 6px",
              display: "flex",
              flexDirection: "column",
              gap: 8,
            }}
          >
            <div className={styles.optionGroup} style={{ padding: 0 }}>
              Save current filters
            </div>
            <div style={{ display: "flex", gap: 6 }}>
              <Input
                value={name}
                placeholder={canSave ? "Filter name" : "Apply a filter first"}
                disabled={!canSave || isPending}
                maxLength={80}
                onChange={(event) => setName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && canSave && name.trim() !== "") {
                    event.preventDefault();
                    handleSave();
                  }
                }}
                style={{ flex: 1, minWidth: 0, fontSize: 13, padding: "6px 10px" }}
              />
              <button
                type="button"
                className="btn btn--primary"
                style={{ padding: "6px 14px", fontSize: 13 }}
                disabled={!canSave || isPending || name.trim() === ""}
                onClick={handleSave}
              >
                Save
              </button>
            </div>
            {error !== null && (
              <p className={styles.formError} style={{ margin: 0 }}>
                {error}
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
