"use client";

/**
 * Submit button that asks for confirmation first (Task A3) — used for the
 * destructive Reject actions in /inbox (rejecting deletes files + rows).
 * Tiny client island so the rest of the Inbox stays server-rendered plain
 * forms; window.confirm keeps it dependency-free.
 */
import type { ReactNode } from "react";

export function ConfirmSubmit({
  confirmText,
  className,
  children,
}: {
  confirmText: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="submit"
      className={className}
      onClick={(event) => {
        if (!window.confirm(confirmText)) event.preventDefault();
      }}
    >
      {children}
    </button>
  );
}
