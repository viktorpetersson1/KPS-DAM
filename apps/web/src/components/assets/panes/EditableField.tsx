"use client";

/**
 * EditableField — the Info tab's inline title / description editors
 * (lightbox-spec §2: "Title renders as a filled input… click → edit →
 * blur/Enter saves. Optimistic UI, error on failure").
 *
 * Behaviour contract
 * - Editors see a filled control that already looks editable (Bynder does not
 *   hide the affordance behind a hover pencil). Viewers get plain text — the
 *   caller passes canEdit=false and no input is ever rendered.
 * - Commit on blur, and on Enter for the single-line variant (Enter inserts a
 *   newline in the textarea; ⌘/Ctrl+Enter commits it).
 * - Escape reverts to the last persisted value and gives up focus.
 * - Optimistic: the new value is shown immediately, the row dims while the
 *   action is in flight, and a failure rolls the field back and prints the
 *   server's message underneath. No toast — the error belongs next to the
 *   field that refused to save.
 *
 * The parent owns persistence (onSave) so this component stays reusable and
 * free of any knowledge about assets.
 */

import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";

import styles from "../lightbox.module.css";

export function EditableField({
  value,
  onSave,
  canEdit,
  label,
  placeholder,
  multiline = false,
  maxLength,
  variant = "body",
}: {
  /** Persisted value from the server (resets local state when it changes). */
  value: string;
  onSave: (next: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  canEdit: boolean;
  /** Accessible name — rendered as a visually hidden label. */
  label: string;
  placeholder?: string;
  multiline?: boolean;
  maxLength?: number;
  /** "title" = serif display sizing; "body" = 13px sans. */
  variant?: "title" | "body";
}) {
  const [draft, setDraft] = useState(value);
  const [committed, setCommitted] = useState(value);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fieldRef = useRef<HTMLInputElement | HTMLTextAreaElement>(null);

  /* Server truth wins whenever it changes (asset switch, router.refresh()). */
  useEffect(() => {
    setDraft(value);
    setCommitted(value);
    setError(null);
  }, [value]);

  if (!canEdit) {
    const text = value.trim();
    if (text === "") return null;
    return (
      <p className={variant === "title" ? styles.readTitle : styles.readBody}>{text}</p>
    );
  }

  async function commit() {
    const next = draft.trim();
    if (next === committed.trim()) {
      setDraft(committed);
      return;
    }
    const previous = committed;
    // Optimistic: adopt the new value now, roll back only if the server says no.
    setCommitted(next);
    setDraft(next);
    setSaving(true);
    setError(null);
    const result = await onSave(next);
    setSaving(false);
    if (!result.ok) {
      setCommitted(previous);
      setDraft(previous);
      setError(result.error);
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation(); // don't let the lightbox close on a cancelled edit
      setDraft(committed);
      setError(null);
      fieldRef.current?.blur();
      return;
    }
    if (event.key === "Enter" && (!multiline || event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      fieldRef.current?.blur(); // blur commits
    }
  }

  return (
    <div className={styles.editable} data-saving={saving ? "true" : undefined}>
      {multiline ? (
        <textarea
          ref={fieldRef as RefObject<HTMLTextAreaElement | null>}
          className={`${styles.field} ${styles.fieldArea}`}
          rows={3}
          value={draft}
          aria-label={label}
          aria-invalid={error !== null}
          placeholder={placeholder}
          maxLength={maxLength}
          disabled={saving}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => void commit()}
          onKeyDown={onKeyDown}
        />
      ) : (
        <input
          ref={fieldRef as RefObject<HTMLInputElement | null>}
          type="text"
          className={`${styles.field} ${variant === "title" ? styles.fieldTitle : ""}`}
          value={draft}
          aria-label={label}
          aria-invalid={error !== null}
          placeholder={placeholder}
          maxLength={maxLength}
          disabled={saving}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => void commit()}
          onKeyDown={onKeyDown}
        />
      )}
      {error !== null && <p className={styles.fieldError}>{error}</p>}
    </div>
  );
}
