"use client";

/**
 * Dialog — controlled modal over the native <dialog> element (no new deps).
 *
 * Usage (from a client component):
 *   const [open, setOpen] = useState(false);
 *   <Dialog open={open} onClose={() => setOpen(false)} title="Download">…</Dialog>
 *
 * Native <dialog> gives us focus trapping, Esc-to-close (the `cancel` event)
 * and ::backdrop for free; this wrapper only syncs the imperative
 * showModal()/close() API with React's declarative `open` prop and adds
 * backdrop-click-to-close.
 */
import { useEffect, useRef, type MouseEvent, type ReactNode } from "react";

import { cx } from "@/lib/design";

export interface DialogProps {
  open: boolean;
  /** Called for every close path: Esc, backdrop click, close button. */
  onClose: () => void;
  title?: string;
  children: ReactNode;
  className?: string;
}

export function Dialog({ open, onClose, title, children, className }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  function handleBackdropClick(event: MouseEvent<HTMLDialogElement>) {
    // Clicks on the backdrop land on the <dialog> element itself; clicks on
    // content land on descendants.
    if (event.target === ref.current) {
      onClose();
    }
  }

  return (
    <dialog
      ref={ref}
      className={cx("dialog", className)}
      // Fires after Esc (via `cancel`) and programmatic close — keeps the
      // parent's `open` state honest no matter how the dialog was dismissed.
      onClose={onClose}
      onClick={handleBackdropClick}
    >
      <div className="dialog__header">
        {title !== undefined ? (
          <h2 className="dialog__title">{title}</h2>
        ) : (
          <span aria-hidden="true" />
        )}
        <button
          type="button"
          className="dialog__close"
          aria-label="Close dialog"
          onClick={onClose}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
              d="M3 3l10 10M13 3L3 13"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
        </button>
      </div>
      <div className="dialog__body">{children}</div>
    </dialog>
  );
}
