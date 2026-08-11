"use client";

/**
 * FilterBar — the faceted filter row (Tasks B1 + A1 + F, Bynder parity).
 *
 * One dropdown per facet (Company · Asset Type → Sub-Type cascading ·
 * Project profile · Campaign · Terms of use · Location · Year), plus the
 * Task A1 additions: Advanced (one grouped panel: Orientation · Added ·
 * File type · File size), Color (swatch grid over the 12 fixed buckets —
 * navy outline when active) and Tags (multi-select with counts). "Saved
 * filters" sits at the right end of the bar — see SavedFilters.tsx.
 *
 * Task F, Bynder parity: "Project profile" is ONE dropdown holding three
 * sub-facets under micro-label sub-headings — Project names (?project=),
 * Client sector (?sector=) and Project value US$ (?valueband=) — exactly as
 * Bynder groups them. Terms of use gets its own dropdown listing only
 * "Seek permission", the single value Bynder surfaces.
 *
 * Checkbox multi-select with the count in a gray pill per option
 * (design-tokens.md "counts right-aligned in gray pills"). Zero-count
 * options are hidden UNLESS currently selected (they must stay un-tickable);
 * the query layer returns them all so chips can always resolve labels.
 * `added` is single-select (a recency window) — its checkbox replaces
 * rather than accumulates.
 *
 * URL is the single source of truth: every toggle rewrites the live
 * URLSearchParams and router.push()es (plain URLSearchParams — nuqs is
 * installed but its NuqsAdapter mount lives in the shell zone's layout.tsx,
 * outside this task's file zone). Facet changes reset page + mediaId.
 */

import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { Badge } from "@/components/ui/Badge";
import { COLOR_BUCKETS } from "@/lib/assets/color-buckets";
import {
  ALL_FILTER_PARAM_KEYS,
  TERMS_PRIMARY_VALUE,
  type FilterParamKey,
  type ExtendedAssetFilters,
  type ExtendedFacetCounts,
  type SavedFilterItem,
} from "@/lib/assets/search-params";
import {
  ASSET_TYPES,
  ASSET_TYPE_LABELS,
  type FacetParamKey,
  type FacetValue,
} from "@/lib/assets/types";
import { formatCount } from "@/lib/assets/format";

import { SavedFilters } from "./SavedFilters";
import styles from "./assets.module.css";

/**
 * Plain single-facet dropdowns, in bar order. `project` is absent on
 * purpose: it lives inside the grouped "Project profile" panel below.
 */
const FACETS: { key: FacetParamKey; label: string }[] = [
  { key: "company", label: "Company" },
  { key: "type", label: "Asset Type" },
  { key: "subtype", label: "Asset Sub-Type" },
  { key: "campaign", label: "Campaign" },
  { key: "location", label: "Location" },
  { key: "year", label: "Year" },
];

/** The three sub-facets Bynder groups under "Project Profile". */
const PROJECT_PROFILE_GROUPS: { key: FilterParamKey; heading: string }[] = [
  { key: "project", heading: "Project names" },
  { key: "sector", heading: "Client sector" },
  { key: "valueband", heading: "Project value US$" },
];

/**
 * Chip order — the bar's reading order, not the param-key order: the three
 * project-profile keys stay adjacent, then terms, then the A1 dimensions.
 */
const CHIP_KEY_ORDER: FilterParamKey[] = [
  "company",
  "type",
  "subtype",
  "project",
  "sector",
  "valueband",
  "campaign",
  "terms",
  "location",
  "year",
  "orientation",
  "added",
  "filetype",
  "sizeband",
  "color",
  "tags",
];

/** Which dropdown is open (the grouped/A1 panels join the facet keys). */
type OpenKey = FacetParamKey | "projectProfile" | "terms" | "advanced" | "color" | "tags";

function selectedValues(filters: ExtendedAssetFilters, key: FilterParamKey): string[] {
  if (key === "year") return filters.year.map(String);
  if (key === "added") return filters.added !== undefined ? [filters.added] : [];
  return filters[key];
}

/**
 * Membership tests run case-insensitively. Enum/uuid facets are already
 * canonical, but the free-text project-profile values arrive from the URL in
 * whatever case the sharer typed ("?sector=banking %26 finance"), and their
 * checkbox must still read as ticked against the "Banking & Finance" option.
 */
function lowerSet(vals: string[]): Set<string> {
  return new Set(vals.map((v) => v.toLowerCase()));
}

export function FilterBar({
  facets,
  filters,
  savedFilters,
}: {
  facets: ExtendedFacetCounts;
  filters: ExtendedAssetFilters;
  savedFilters: SavedFilterItem[];
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [openKey, setOpenKey] = useState<OpenKey | null>(null);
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
   * URL param values may be display labels ("Project Photography", "JPG",
   * "Last 30 days") instead of canonical values — the searchParams contract
   * accepts both. Checkbox toggles compare against option VALUES, so
   * canonicalize what's in the address bar first (label → value,
   * case-insensitive) or unticking a label-written filter would append the
   * canonical value instead of removing the label.
   */
  function canonicalValue(key: FilterParamKey, raw: string): string {
    const options = facets[key];
    const hit =
      options.find((o) => o.value === raw) ??
      options.find((o) => o.label.toLowerCase() === raw.toLowerCase());
    return hit?.value ?? raw;
  }

  function toggleValue(key: FilterParamKey, value: string) {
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

  /** Single-select toggle for the `added` window: replace or clear. */
  function toggleAdded(value: string) {
    const params = new URLSearchParams(searchParams.toString());
    if (filters.added === value) {
      params.delete("added");
    } else {
      params.set("added", value);
    }
    apply(params);
  }

  function clearSearch() {
    const params = new URLSearchParams(searchParams.toString());
    params.delete("q");
    apply(params);
  }

  function clearAll() {
    const params = new URLSearchParams(searchParams.toString());
    for (const key of ALL_FILTER_PARAM_KEYS) params.delete(key);
    params.delete("q");
    apply(params);
  }

  /* Active-filter chips (labels resolved from the facet lists). */
  const chips: { key: FilterParamKey; value: string; label: string }[] = [];
  for (const key of CHIP_KEY_ORDER) {
    const options = facets[key];
    for (const value of selectedValues(filters, key)) {
      // Exact first, then case-insensitive (free-text sector/valueband).
      const hit =
        options.find((o) => o.value === value) ??
        options.find((o) => o.value.toLowerCase() === value.toLowerCase());
      chips.push({ key, value, label: hit?.label ?? value });
    }
  }
  const hasActiveFilters = chips.length > 0 || filters.q !== undefined;

  function removeChip(chip: { key: FilterParamKey; value: string }) {
    if (chip.key === "added") toggleAdded(chip.value);
    else toggleValue(chip.key, chip.value);
  }

  /** `selected` is a LOWER-CASED set (see lowerSet). */
  function renderOption(
    key: FilterParamKey,
    option: FacetValue,
    selected: Set<string>,
    onToggle: (value: string) => void = (value) => toggleValue(key, value),
  ) {
    return (
      <label key={option.value} className={styles.optionRow}>
        <input
          type="checkbox"
          checked={selected.has(option.value.toLowerCase())}
          onChange={() => onToggle(option.value)}
        />
        <span className={styles.optionLabel} title={option.label}>
          {option.label}
        </span>
        <Badge>{formatCount(option.count)}</Badge>
      </label>
    );
  }

  const visibleFor =
    (selected: Set<string>) =>
    (option: FacetValue): boolean =>
      option.count > 0 || selected.has(option.value.toLowerCase());

  function renderPanel(key: FacetParamKey) {
    const selected = lowerSet(selectedValues(filters, key));
    const visible = visibleFor(selected);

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

  /** Advanced — Bynder-style single panel, grouped micro-label sections. */
  function renderAdvancedPanel() {
    const groups: {
      key: FilterParamKey;
      heading: string;
      onToggle?: (value: string) => void;
    }[] = [
      { key: "orientation", heading: "Orientation" },
      { key: "added", heading: "Added", onToggle: toggleAdded },
      { key: "filetype", heading: "File type" },
      { key: "sizeband", heading: "File size" },
    ];

    return (
      <div className={styles.panelPop} role="group" aria-label="Advanced filters">
        {groups.map((group) => {
          const selected = lowerSet(selectedValues(filters, group.key));
          const options = facets[group.key].filter(visibleFor(selected));
          if (options.length === 0) return null;
          return (
            <div key={group.key}>
              <div className={styles.optionGroup}>{group.heading}</div>
              {options.map((option) =>
                renderOption(group.key, option, selected, group.onToggle),
              )}
            </div>
          );
        })}
      </div>
    );
  }

  /**
   * Project profile — Bynder's grouped dropdown: Project names · Client
   * sector · Project value US$ in one panel, each under its own micro-label
   * with a hairline above. The (potentially long) project-name list scrolls
   * inside its own section so the two sub-facets below stay reachable.
   */
  function renderProjectProfilePanel() {
    const sections = PROJECT_PROFILE_GROUPS.map((group) => {
      const selected = lowerSet(selectedValues(filters, group.key));
      return {
        ...group,
        selected,
        options: facets[group.key].filter(visibleFor(selected)),
      };
    });

    return (
      <div
        className={`${styles.panelPop} ${styles.panelPopWide}`}
        role="group"
        aria-label="Project profile filters"
      >
        {sections.every((s) => s.options.length === 0) ? (
          <p className={styles.emptyOptions}>No matching project values.</p>
        ) : (
          sections.map((section, i) => (
            <div key={section.key}>
              {i > 0 && <div className={styles.groupDivider} />}
              <div className={styles.optionGroup}>{section.heading}</div>
              {section.options.length === 0 ? (
                <p className={styles.emptyOptions}>No matching values.</p>
              ) : (
                <div className={section.key === "project" ? styles.optionScroll : undefined}>
                  {section.options.map((option) =>
                    renderOption(section.key, option, section.selected),
                  )}
                </div>
              )}
            </div>
          ))
        )}
      </div>
    );
  }

  /**
   * Terms of use — Bynder lists only "Seek permission" here, so that value
   * always shows (even at count 0, unlike every other facet) and the
   * complementary "Unrestricted" appears only when a hand-written URL
   * selected it, keeping its chip removable.
   */
  function renderTermsPanel() {
    const selected = lowerSet(filters.terms);
    const options = facets.terms.filter(
      (o) => o.value === TERMS_PRIMARY_VALUE || selected.has(o.value.toLowerCase()),
    );
    return (
      <div className={styles.panelPop} role="group" aria-label="Terms of use options">
        {options.map((option) => renderOption("terms", option, selected))}
      </div>
    );
  }

  /** Color — swatch grid over the 12 buckets; active = navy outline. */
  function renderColorPanel() {
    const selected = lowerSet(filters.color);
    return (
      <div
        className={styles.panelPop}
        role="group"
        aria-label="Color options"
        style={{ minWidth: 0 }}
      >
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(4, 36px)",
            gap: 10,
            padding: 8,
          }}
        >
          {facets.color.map((option) => {
            const bucket = COLOR_BUCKETS.find((b) => b.key === option.value);
            const active = selected.has(option.value.toLowerCase());
            const empty = option.count === 0 && !active;
            return (
              <button
                key={option.value}
                type="button"
                aria-pressed={active}
                aria-label={`${option.label} (${formatCount(option.count)})`}
                title={`${option.label} · ${formatCount(option.count)}`}
                disabled={empty}
                onClick={() => toggleValue("color", option.value)}
                style={{
                  width: 36,
                  height: 36,
                  borderRadius: "var(--radius)",
                  background: bucket?.swatch,
                  border:
                    option.value === "white"
                      ? "1px solid var(--border)"
                      : "1px solid transparent",
                  outline: active ? "2px solid var(--navy)" : "none",
                  outlineOffset: 2,
                  opacity: empty ? 0.22 : 1,
                  cursor: empty ? "default" : "pointer",
                  padding: 0,
                }}
              />
            );
          })}
        </div>
      </div>
    );
  }

  function renderTagsPanel() {
    const selected = lowerSet(filters.tags);
    const options = facets.tags.filter(visibleFor(selected));
    return (
      <div className={styles.panelPop} role="group" aria-label="Tag options">
        {options.length === 0 ? (
          <p className={styles.emptyOptions}>No matching tags.</p>
        ) : (
          options.map((option) => renderOption("tags", option, selected))
        )}
      </div>
    );
  }

  function dropdownButton(
    key: OpenKey,
    label: string,
    selectedCount: number,
    panel: () => ReactNode,
  ) {
    const isOpen = openKey === key;
    return (
      <div key={key} className={styles.facet}>
        <button
          type="button"
          className={`${styles.facetBtn} ${
            isOpen || selectedCount > 0 ? styles.facetBtnActive : ""
          }`}
          aria-expanded={isOpen}
          aria-haspopup="true"
          onClick={() => setOpenKey(isOpen ? null : key)}
        >
          {label}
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
        {isOpen && panel()}
      </div>
    );
  }

  const advancedCount =
    filters.orientation.length +
    (filters.added !== undefined ? 1 : 0) +
    filters.filetype.length +
    filters.sizeband.length;

  /* One badge for the whole grouped dropdown (all three sub-facets). */
  const projectProfileCount =
    filters.project.length + filters.sector.length + filters.valueband.length;

  /** Bar order: the grouped Project profile sits where Project used to. */
  const bar: ReactNode[] = [];
  for (const facet of FACETS) {
    if (facet.key === "campaign") {
      bar.push(
        dropdownButton(
          "projectProfile",
          "Project profile",
          projectProfileCount,
          renderProjectProfilePanel,
        ),
      );
    }
    bar.push(
      dropdownButton(facet.key, facet.label, selectedValues(filters, facet.key).length, () =>
        renderPanel(facet.key),
      ),
    );
    if (facet.key === "campaign") {
      bar.push(
        dropdownButton("terms", "Terms of use", filters.terms.length, renderTermsPanel),
      );
    }
  }

  return (
    <div ref={rootRef}>
      <div className={styles.filterBar}>
        {bar}

        {dropdownButton("advanced", "Advanced", advancedCount, renderAdvancedPanel)}
        {dropdownButton("color", "Color", filters.color.length, renderColorPanel)}
        {dropdownButton("tags", "Tags", filters.tags.length, renderTagsPanel)}

        <div style={{ marginLeft: "auto" }}>
          <SavedFilters saved={savedFilters} />
        </div>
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
                onClick={() => removeChip(chip)}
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
