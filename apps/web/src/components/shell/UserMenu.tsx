"use client";

/**
 * Round user button + dropdown (Viktor, 2026-08-10): replaces the inline
 * "name / Sign out" text. Navy circle showing the user's initials; clicking
 * opens a small settings panel with user information and Sign out. More
 * settings entries (preferences, language, admin) land here later.
 *
 * The sign-out server action is passed down from the Header server component.
 */
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

interface UserMenuProps {
  name: string;
  email: string | null;
  role: string;
  signOutAction: () => Promise<void>;
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).slice(0, 2);
  return parts.map((p) => p[0]?.toUpperCase() ?? "").join("") || "U";
}

export function UserMenu({ name, email, role, signOutAction }: UserMenuProps) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (root.current && !root.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div className="user-menu" ref={root}>
      <button
        type="button"
        className="header-fab"
        aria-label="Account and settings"
        aria-expanded={open}
        aria-haspopup="menu"
        title="Account and settings"
        onClick={() => setOpen((v) => !v)}
      >
        <span className="user-menu__initials">{initials(name)}</span>
      </button>

      {open && (
        <div className="user-menu__panel" role="menu">
          <div className="user-menu__info">
            <span className="user-menu__name">{name}</span>
            {email && <span className="user-menu__email">{email}</span>}
            <span className="user-menu__role">{role}</span>
          </div>
          {role === "admin" && (
            <>
              <div className="user-menu__divider" />
              {/* Small-caps letterspaced micro-label (design tokens); styled
                  inline — globals.css belongs to the shell zone. */}
              <span
                style={{
                  display: "block",
                  padding: "6px 12px 2px",
                  fontSize: 10.5,
                  fontWeight: 600,
                  letterSpacing: "0.1em",
                  textTransform: "uppercase",
                  color: "var(--muted)",
                }}
              >
                Admin
              </span>
              <Link
                href="/inbox"
                className="user-menu__item"
                role="menuitem"
                style={{ display: "block", textDecoration: "none" }}
                onClick={() => setOpen(false)}
              >
                Inbox
              </Link>
              <Link
                href="/news/admin"
                className="user-menu__item"
                role="menuitem"
                style={{ display: "block", textDecoration: "none" }}
                onClick={() => setOpen(false)}
              >
                News admin
              </Link>
              <Link
                href="/admin/analytics"
                className="user-menu__item"
                role="menuitem"
                style={{ display: "block", textDecoration: "none" }}
                onClick={() => setOpen(false)}
              >
                Analytics
              </Link>
            </>
          )}
          <div className="user-menu__divider" />
          <form action={signOutAction}>
            <button type="submit" className="user-menu__item" role="menuitem">
              Sign out
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
