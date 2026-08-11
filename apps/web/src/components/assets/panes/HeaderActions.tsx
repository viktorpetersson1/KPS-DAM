"use client";

/**
 * HeaderActions — the "● Share media" and "⊞ Add to collection" controls that
 * sit under the title in the lightbox header (lightbox-spec §Layout).
 *
 * Both are popovers over the dark ground rather than modals: Bynder keeps the
 * asset visible while you share or file it.
 *
 * Share media offers the two links that already exist in this product:
 *   - the in-portal deep link (?mediaId=… — needs sign-in), and
 *   - a pointer to the permanent public link, which is minted from the Info
 *     tab's Public link section (admin/contributor only). Minting is NOT
 *     duplicated here; one mint surface, one revoke surface.
 *
 * Add to collection reuses the EXPORTED addAssetsToCollection action from
 * lib/collections/actions and the /api/collections/options list — the same
 * cross-zone contract BatchBar consumes for the multi-select bar.
 */

import { useEffect, useRef, useState, type ReactNode } from "react";

import { CopyButton } from "@/components/collections/CopyButton";
import { addAssetsToCollection } from "@/lib/collections/actions";

import styles from "../lightbox.module.css";

interface CollectionOption {
  id: string;
  name: string;
}

/** Shared popover shell: outside-click + Escape close, anchored under the button. */
function Popover({
  label,
  icon,
  children,
  onOpen,
}: {
  label: string;
  icon: ReactNode;
  children: ReactNode;
  onOpen?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        // Close the popover, not the whole lightbox.
        event.stopPropagation();
        setOpen(false);
      }
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  return (
    <div ref={rootRef} className={styles.headAnchor}>
      <button
        type="button"
        className={styles.headBtn}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => {
          setOpen((v) => {
            if (!v) onOpen?.();
            return !v;
          });
        }}
      >
        <span className={styles.headBtnIcon} aria-hidden="true">
          {icon}
        </span>
        {label}
      </button>
      {open && (
        <div className={styles.headPop} role="dialog" aria-label={label}>
          {children}
        </div>
      )}
    </div>
  );
}

export function ShareMediaButton({ shareUrl, title }: { shareUrl: string; title: string }) {
  return (
    <Popover
      label="Share media"
      icon={
        <svg width="13" height="13" viewBox="0 0 14 14" fill="none" aria-hidden="true">
          <circle cx="11" cy="3" r="2" stroke="currentColor" strokeWidth="1.3" />
          <circle cx="3" cy="7" r="2" stroke="currentColor" strokeWidth="1.3" />
          <circle cx="11" cy="11" r="2" stroke="currentColor" strokeWidth="1.3" />
          <path d="M4.8 6 9.2 4M4.8 8l4.4 2" stroke="currentColor" strokeWidth="1.3" />
        </svg>
      }
    >
      <div className={styles.headPopHead}>Share “{title}”</div>
      <p className={styles.headPopHint}>
        Portal link — opens this asset in the brand portal. The recipient needs a
        KPS sign-in.
      </p>
      <div className={styles.headPopRow}>
        <span className={styles.headPopUrl} title={shareUrl}>
          {shareUrl}
        </span>
        <CopyButton value={shareUrl} />
      </div>
      <p className={styles.headPopHint}>
        Need a link that works without signing in? Mint a permanent public link
        from <strong>Info → Public link</strong>.
      </p>
    </Popover>
  );
}

export function AddToCollectionButton({ assetId }: { assetId: string }) {
  const [options, setOptions] = useState<CollectionOption[] | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  function load() {
    if (options !== null) return;
    fetch("/api/collections/options")
      .then(async (res) => {
        if (!res.ok) throw new Error(`(${res.status})`);
        const body = (await res.json()) as { collections: CollectionOption[] };
        setOptions(body.collections);
      })
      .catch(() => setError("Could not load collections."));
  }

  async function pick(option: CollectionOption) {
    setPendingId(option.id);
    setMessage(null);
    setError(null);
    try {
      const { added } = await addAssetsToCollection(option.id, [assetId]);
      setMessage(added === 0 ? `Already in “${option.name}”.` : `Added to “${option.name}”.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add to the collection.");
    }
    setPendingId(null);
  }

  return (
    <Popover
      label="Add to collection"
      onOpen={load}
      icon={
        <svg width="13" height="13" viewBox="0 0 14 14" fill="none" aria-hidden="true">
          <rect x="1.5" y="2.5" width="11" height="9" rx="1.5" stroke="currentColor" strokeWidth="1.3" />
          <path d="M7 5.2v3.6M5.2 7h3.6" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
        </svg>
      }
    >
      <div className={styles.headPopHead}>Add to collection</div>
      {error !== null && <p className={styles.headPopError}>{error}</p>}
      {message !== null && <p className={styles.headPopHint}>{message}</p>}
      {options === null && error === null ? (
        <p className={styles.headPopHint}>Loading…</p>
      ) : options !== null && options.length === 0 ? (
        <p className={styles.headPopHint}>
          No collections yet — create one on the Collections page.
        </p>
      ) : (
        <div className={styles.headPopList}>
          {options?.map((option) => (
            <button
              key={option.id}
              type="button"
              className={styles.headPopItem}
              disabled={pendingId !== null}
              title={option.name}
              onClick={() => void pick(option)}
            >
              {pendingId === option.id ? "Adding…" : option.name}
            </button>
          ))}
        </div>
      )}
    </Popover>
  );
}
