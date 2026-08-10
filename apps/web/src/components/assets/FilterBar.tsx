"use client";

/**
 * FilterBar — the faceted filter row (Task B1, Bynder parity).
 *
 * One dropdown per facet (Company · Asset Type → Sub-Type cascading ·
 * Project · Campaign · Location · Year): checkbox multi-select with the
 * count in a gray pill per option (design-tokens.md "counts right-aligned
 * in gray pills"). Zero-count options are hidden UNLESS currently selected
 * (they must stay un-tickable); the query layer returns them all so chips
 * can always resolve labels.
 *
 * URL is the single source of truth: every toggle rewrites the live
 * URLSearchParams and router.push()es (plain URLSearchParams — nuqs is
 * installed but its NuqsAdapter mount lives in the shell zone's layout.tsx,
 * outside this task's file zone). Facet changes reset page + mediaId.
 */

import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { Badge } from "@/components/ui/Badge";
import {
  ASSET_TYPES,
  ASSET_TYPE_LABELS,
  FACET_PARAM_KEYS,
  type AssetFilters,
  type FacetCounts,
  type FacetParamKey,
  type FacetValue,
} from "@/lib/assets/types";
import { formatCount } from "@/lib/assets/format";

import styles from "./assets.module.css";

const FACETS: { key: FacetParamKey; label: string }[] = [
  { key: "company", label: "Company" },
  { key: "type", label: "Asset Type" },
  { key: "subtype", label: "Asset Sub-Type" },
  { key: "project", label: "Project" },
  { key: "campaign", label: "Campaign" },
  { key: "location", label: "Location" },
  { key: "year", label: "Year" },
];

function selectedValues(filters: AssetFilters, key: FacetParamKey): string[] {
  if (key === "year") return filters.year.map(String);
  return filters[key];
}

export function FilterBar({
  facets,
  filters,
}: {
  facets: FacetCounts;
  filters: AssetFilters;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [openKey, setOpenKey] = useState<FacetParamKey | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  /* Close the open dropdown on outside click / Escape. */
  useEffect(() => {
    if (openKey === null) return;
    function onPointerDown(event: PointerEvent) {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpenKey(null);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setOpenKey(null);
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [openKey]);

  function apply(params: URLSearchParams) {
    // Any filter change restarts the result set: page + open lightbox drop.
    params.delete("page");
    params.delete("mediaId");
    const qs = params.toString();
    router.push(qs === "" ? "/media" : `/media?${qs}`, { scroll: false });
  }

  /**
   * URL param values may be display labels ("Project Photography") instead of
   * uuids — the searchParams contract accepts both. Checkbox toggles compare
   * against option VALUES, so canonicalize what's in the address bar first
   * (label → value, case-insensitive) or unticking a label-written filter
   * would append the uuid instead of removing the label.
   */
  function canonicalValue(key: FacetParamKey, raw: string): string {
    const options = facets[key];
    const hit =
      options.find((o) => o.value === raw) ??
      options.find((o) => o.label.toLowerCase() === raw.toLowerCase());
    return hit?.value ?? raw;
  }

  function toggleValue(key: FacetParamKey, value: string) {
    const params = new URLSearchParams(searchParams.toString());
    const current = new Set(
      params
        .getAll(key)
        .flatMap((v) => v.split(","))
        .map((v) => v.trim())
        .filter((v) => v !== "")
        .map((v) => canonicalValue(key, v)),
    );
    if (current.has(value)) {
      current.delete(value);
    } else {
      current.add(value);
    }
    params.delete(key);
    for (const v of current) params.append(key, v);
    apply(params);
  }

  function clearSearch() {
    const params = new URLSearchParams(searchParams.toString());
    params.delete("q");
    apply(params);
  }

  function clearAll() {
    const params = new URLSearchParams(searchParams.toString());
    for (const key of FACET_PARAM_KEYS) params.delete(key);
    params.delete("q");
    apply(params);
  }

  /* Active-filter chips (labels resolved from the facet lists). */
  const chips: { key: FacetParamKey; value: string; label: string }[] = [];
  for (const facet of FACETS) {
    const options = facets[facet.key];
    for (const value of selectedValues(filters, facet.key)) {
      chips.push({
        key: facet.key,
        value,
        label: options.find((o) => o.value === value)?.label ?? value,
      });
    }
  }
  const hasActiveFilters = chips.length > 0 || filters.q !== undefined;

  function renderOption(key: FacetParamKey, option: FacetValue, selected: Set<string>) {
    return (
      <label key={option.value} className={styles.optionRow}>
        <input
          type="checkbox"
          checked={selected.has(option.value)}
          onChange={() => toggleValue(key, option.value)}
        />
        <span className={styles.optionLabel} title={option.label}>
          {option.label}
        </span>
        <Badge>{formatCount(option.count)}</Badge>
      </label>
    );
  }

  function renderPanel(key: FacetParamKey) {
    const selected = new Set(selectedValues(filters, key));
    const visible = (option: FacetValue) => option.count > 0 || selected.has(option.value);

    if (key === "subtype") {
      /* Cascading Type → Sub-Type: group by parent type; when a type filter
         is active only its groups show (counts already reflect it — the type
         dimension is included in the subtype facet's WHERE). */
      const groups = ASSET_TYPES.filter(
        (t) => filters.type.length === 0 || filters.type.includes(t),
      )
        .map((t) => ({
          type: t,
          options: facets.subtype.filter((o) => o.group === t && visible(o)),
        }))
        .filter((g) => g.options.length > 0);

      return (
        <div className={styles.panelPop} role="group" aria-label="Asset Sub-Type options">
          {groups.length === 0 ? (
            <p className={styles.emptyOptions}>No matching sub-types.</p>
          ) : (
            groups.map((group) => (
              <div key={group.type}>
                <div className={styles.optionGroup}>{ASSET_TYPE_LABELS[group.type]}</div>
                {group.options.map((option) => renderOption(key, option, selected))}
              </div>
            ))
          )}
        </div>
      );
    }

    const options = facets[key].filter(visible);
    return (
      <div className={styles.panelPop} role="group" aria-label={`${key} options`}>
        {options.length === 0 ? (
          <p className={styles.emptyOptions}>No matching values.</p>
        ) : (
          options.map((option) => renderOption(key, option, selected))
        )}
      </div>
    );
  }

  return (
    <div ref={rootRef}>
      <div className={styles.filterBar}>
        {FACETS.map((facet) => {
          const selectedCount = selectedValues(filters, facet.key).length;
          const isOpen = openKey === facet.key;
          return (
            <div key={facet.key} className={styles.facet}>
              <button
                type="button"
                className={`${styles.facetBtn} ${
                  isOpen || selectedCount > 0 ? styles.facetBtnActive : ""
                }`}
                aria-expanded={isOpen}
                aria-haspopup="true"
                onClick={() => setOpenKey(isOpen ? null : facet.key)}
              >
                {facet.label}
                {selectedCount > 0 && <Badge variant="navy">{selectedCount}</Badge>}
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
              {isOpen && renderPanel(facet.key)}
            </div>
          );
        })}
      </div>

      {hasActiveFilters && (
        <div className={styles.chipsRow}>
          {filters.q !== undefined && (
            <span className={styles.chip}>
              Search: “{filters.q}”
              <button
                type="button"
                className={styles.chipX}
                aria-label={`Clear search ${filters.q}`}
                onClick={clearSearch}
              >
                <ChipXIcon />
              </button>
            </span>
          )}
          {chips.map((chip) => (
            <span key={`${chip.key}:${chip.value}`} className={styles.chip}>
              {chip.label}
              <button
                type="button"
                className={styles.chipX}
                aria-label={`Remove filter ${chip.label}`}
                onClick={() => toggleValue(chip.key, chip.value)}
              >
                <ChipXIcon />
              </button>
            </span>
          ))}
          <button type="button" className={styles.clearAll} onClick={clearAll}>
            Clear all
          </button>
        </div>
      )}
    </div>
  );
}

function ChipXIcon() {
  return (
    <svg width="10" height="10" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path
        d="M2.5 2.5l7 7M9.5 2.5l-7 7"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}
