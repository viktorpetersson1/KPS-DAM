"use client";

/**
 * EditPane — the working pane's Edit tab (lightbox-spec §3).
 *
 * Every taxonomy field as a real control: Company · Asset Type + Sub-Type
 * (cascading) · Project · Campaign · Location · Year · Terms of use · Tags
 * (add/remove chips) · Description. Save + Cancel.
 *
 * Options come from loadEditOptions() → lib/assets/taxonomy-options.ts, i.e.
 * the same asset_subtypes / projects / campaigns / locations / tags tables the
 * filter bar reads — loaded lazily the first time this tab is opened, so the
 * Info tab never pays for them.
 *
 * ADMIN/CONTRIBUTOR ONLY. `pane.canEdit` comes from the server; viewers get a
 * short notice and no form. That is a courtesy, not the gate — saveAssetMetadata
 * re-checks the session role before it writes anything.
 */

import { useEffect, useState, type FormEvent, type ReactNode } from "react";

import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { loadEditOptions, saveAssetMetadata } from "@/lib/assets/asset-edit-actions";

import styles from "../lightbox.module.css";

import {
  MAX_DESCRIPTION,
  MAX_TAGS,
  normalizeTag,
  type AssetEditValues,
  type AssetPaneData,
  type TaxonomyOptions,
} from "./pane-types";

export function EditPane({
  assetId,
  pane,
  onSaved,
}: {
  assetId: string;
  pane: AssetPaneData | null;
  /** Fired after a successful save so the Lightbox can refresh the route. */
  onSaved: (values: AssetEditValues) => void;
}) {
  const [options, setOptions] = useState<TaxonomyOptions | null>(null);
  const [optionsError, setOptionsError] = useState<string | null>(null);
  const [form, setForm] = useState<AssetEditValues | null>(pane?.values ?? null);
  const [tagDraft, setTagDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const canEdit = pane?.canEdit === true;

  /* Reset the form whenever the asset (or its persisted values) changes. */
  useEffect(() => {
    setForm(pane?.values ?? null);
    setTagDraft("");
    setError(null);
    setSaved(false);
  }, [pane]);

  /* Lazy-load the vocabularies on first mount of this tab. */
  useEffect(() => {
    if (!canEdit || options !== null) return;
    let alive = true;
    loadEditOptions()
      .then((result) => {
        if (!alive) return;
        if (result.ok) {
          setOptions(result.options);
        } else {
          setOptionsError(result.error);
        }
      })
      .catch((err: unknown) => {
        if (alive) setOptionsError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      alive = false;
    };
  }, [canEdit, options]);

  if (pane === null) {
    return <p className={styles.paneMuted}>Loading…</p>;
  }

  if (!canEdit) {
    return (
      <div className={styles.paneNotice}>
        <h3 className={styles.paneHead}>Editing is restricted</h3>
        <p className={styles.paneMuted}>
          Your account is view-only. Ask a portal admin for contributor access to
          change an asset&rsquo;s metadata.
        </p>
      </div>
    );
  }

  if (optionsError !== null) {
    return <p className={styles.fieldError}>Could not load the options: {optionsError}</p>;
  }

  if (form === null || options === null) {
    return <p className={styles.paneMuted}>Loading options…</p>;
  }

  const current = form;
  function set<K extends keyof AssetEditValues>(key: K, value: AssetEditValues[K]) {
    setForm((prev) => (prev === null ? prev : { ...prev, [key]: value }));
    setSaved(false);
  }

  /* Cascade: sub-types are scoped to the chosen asset type. */
  const subtypeChoices = options.subtypes.filter((s) => s.assetType === current.assetType);

  function changeType(nextType: string) {
    setForm((prev) => {
      if (prev === null) return prev;
      const stillValid = options?.subtypes.some(
        (s) => s.value === prev.subtypeId && s.assetType === nextType,
      );
      return { ...prev, assetType: nextType, subtypeId: stillValid === true ? prev.subtypeId : "" };
    });
    setSaved(false);
  }

  function addTag(raw: string) {
    const name = normalizeTag(raw);
    if (name === "") return;
    setForm((prev) => {
      if (prev === null) return prev;
      if (prev.tags.includes(name) || prev.tags.length >= MAX_TAGS) return prev;
      return { ...prev, tags: [...prev.tags, name] };
    });
    setTagDraft("");
    setSaved(false);
  }

  function removeTag(name: string) {
    set(
      "tags",
      current.tags.filter((t) => t !== name),
    );
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    setSaved(false);
    // A tag typed but not yet committed with Enter must not be silently lost.
    const pending = normalizeTag(tagDraft);
    const tags =
      pending !== "" && !current.tags.includes(pending) && current.tags.length < MAX_TAGS
        ? [...current.tags, pending]
        : current.tags;

    const result = await saveAssetMetadata({
      assetId,
      company: current.company,
      assetType: current.assetType,
      subtypeId: current.subtypeId,
      projectId: current.projectId,
      campaignId: current.campaignId,
      locationId: current.locationId,
      year: current.year,
      termsOfUse: current.termsOfUse,
      description: current.description,
      tags,
    });
    setSaving(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setForm(result.values);
    setTagDraft("");
    setSaved(true);
    onSaved(result.values);
  }

  return (
    <form className={styles.editForm} onSubmit={(event) => void submit(event)}>
      <Field label="Company">
        <Select value={current.company} onChange={(e) => set("company", e.target.value)}>
          {options.companies.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      </Field>

      <Field label="Asset Type">
        <Select value={current.assetType} onChange={(e) => changeType(e.target.value)}>
          {options.types.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      </Field>

      <Field label="Sub-Type">
        <Select
          value={current.subtypeId}
          disabled={subtypeChoices.length === 0}
          onChange={(e) => set("subtypeId", e.target.value)}
        >
          <option value="">
            {subtypeChoices.length === 0 ? "No sub-types for this type" : "— None —"}
          </option>
          {subtypeChoices.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      </Field>

      <Field label="Project">
        <Select value={current.projectId} onChange={(e) => set("projectId", e.target.value)}>
          <option value="">— None —</option>
          {options.projects.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      </Field>

      <Field label="Campaign">
        <Select value={current.campaignId} onChange={(e) => set("campaignId", e.target.value)}>
          <option value="">— None —</option>
          {options.campaigns.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      </Field>

      <Field label="Location">
        <Select value={current.locationId} onChange={(e) => set("locationId", e.target.value)}>
          <option value="">— None —</option>
          {options.locations.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      </Field>

      <Field label="Year">
        <input
          className="input"
          type="number"
          inputMode="numeric"
          min={1900}
          max={2100}
          step={1}
          list="kps-edit-years"
          placeholder="e.g. 2025"
          value={current.year}
          onChange={(e) => set("year", e.target.value.replace(/[^\d]/g, "").slice(0, 4))}
        />
        <datalist id="kps-edit-years">
          {options.years.map((y) => (
            <option key={y} value={y} />
          ))}
        </datalist>
      </Field>

      <Field label="Terms of use">
        <Select value={current.termsOfUse} onChange={(e) => set("termsOfUse", e.target.value)}>
          <option value="">— Not set —</option>
          {options.terms.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      </Field>

      <Field label="Description">
        <textarea
          className={`input ${styles.fieldArea}`}
          rows={4}
          maxLength={MAX_DESCRIPTION}
          placeholder="Add description"
          value={current.description}
          onChange={(e) => set("description", e.target.value)}
        />
      </Field>

      <Field label={`Tags (${current.tags.length}/${MAX_TAGS})`}>
        <div className={styles.tagEditor}>
          {current.tags.map((tag) => (
            <span key={tag} className={styles.tagChip}>
              {tag}
              <button
                type="button"
                className={styles.tagChipX}
                aria-label={`Remove tag ${tag}`}
                onClick={() => removeTag(tag)}
              >
                ×
              </button>
            </span>
          ))}
          <input
            className={styles.tagInput}
            type="text"
            list="kps-edit-tags"
            placeholder={current.tags.length >= MAX_TAGS ? "Tag limit reached" : "Add a tag…"}
            disabled={current.tags.length >= MAX_TAGS}
            value={tagDraft}
            onChange={(e) => setTagDraft(e.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === ",") {
                event.preventDefault();
                addTag(tagDraft);
              } else if (
                event.key === "Backspace" &&
                tagDraft === "" &&
                current.tags.length > 0
              ) {
                removeTag(current.tags[current.tags.length - 1] as string);
              } else if (event.key === "Escape") {
                event.stopPropagation();
              }
            }}
            onBlur={() => addTag(tagDraft)}
          />
          <datalist id="kps-edit-tags">
            {options.knownTags.map((t) => (
              <option key={t} value={t} />
            ))}
          </datalist>
        </div>
      </Field>

      {error !== null && <p className={styles.fieldError}>{error}</p>}
      {saved && error === null && <p className={styles.paneOk}>Saved.</p>}

      <div className={styles.editActions}>
        <Button
          variant="ghost"
          disabled={saving}
          onClick={() => {
            setForm(pane.values);
            setTagDraft("");
            setError(null);
            setSaved(false);
          }}
        >
          Cancel
        </Button>
        <Button variant="primary" type="submit" disabled={saving}>
          {saving ? "Saving…" : "Save changes"}
        </Button>
      </div>
    </form>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className={styles.editField}>
      <span className={styles.editLabel}>{label}</span>
      {children}
    </label>
  );
}
