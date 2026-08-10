/**
 * Portal header — Bynder parity (design-tokens.md "Shape & layout"):
 * white bar · KPS diamond logo left (links home) · Home/Assets/Collections nav
 * with active pill · centered search (plain GET form → /media?q=, works
 * without JS) · bell placeholder · user name + sign-out · navy "Upload media".
 *
 * Server component: reads the session via auth() (Auth.js v5, JWT strategy —
 * no DB round-trip) and hosts the sign-out server action. Active-nav state
 * lives in the small NavLinks client island.
 */
import Link from "next/link";

import { auth, signOut } from "@/auth";

import { Logo } from "./Logo";
import { NavLinks } from "./NavLinks";
import { UserMenu } from "./UserMenu";

export async function Header() {
  const session = await auth();
  const user = session?.user;

  return (
    <header className="site-header">
      <div className="container site-header__inner">
        <Link
          href="/"
          className="site-header__brand"
          aria-label="KPS World Brand Portal — home"
        >
          <Logo />
        </Link>

        <NavLinks />

        {/* Global search: native GET form so the header needs no JS. The
            /media grid (asset-bank zone) reads ?q= as its search param. */}
        <div className="header-search" role="search">
          <form action="/media" method="get" className="search-box">
            <svg
              className="search-box__icon"
              width="16"
              height="16"
              viewBox="0 0 16 16"
              fill="none"
              aria-hidden="true"
            >
              <circle cx="7" cy="7" r="5.25" stroke="currentColor" strokeWidth="1.5" />
              <path
                d="M11 11l3.5 3.5"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </svg>
            <input
              type="search"
              name="q"
              placeholder="Search assets"
              aria-label="Search assets"
              className="input search-box__input"
              autoComplete="off"
            />
          </form>
        </div>

        <div className="site-header__actions">
          {/* Notifications — placeholder until the notification center lands. */}
          <button
            type="button"
            className="icon-btn"
            aria-label="Notifications (coming soon)"
            title="Notifications (coming soon)"
          >
            <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
              <path
                d="M9 2.25a4.5 4.5 0 0 0-4.5 4.5c0 3.2-1 4.3-1.75 5.05a.5.5 0 0 0 .36.85h11.78a.5.5 0 0 0 .36-.85c-.75-.75-1.75-1.85-1.75-5.05A4.5 4.5 0 0 0 9 2.25Z"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinejoin="round"
              />
              <path
                d="M7.4 15a1.75 1.75 0 0 0 3.2 0"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </svg>
          </button>

          {user ? (
            <UserMenu
              name={user.name ?? user.email ?? "Signed in"}
              email={user.email ?? null}
              role={user.role}
              signOutAction={async () => {
                "use server";
                await signOut({ redirectTo: "/" });
              }}
            />
          ) : (
            // Middleware gates the portal, so this only shows on public pages.
            <Link href="/api/auth/signin" className="nav-link">
              Sign in
            </Link>
          )}

          {/* Round upload CTA (Viktor 2026-08-10): icon-only, navy circle */}
          <Link
            href="/upload"
            className="header-fab"
            aria-label="Upload media"
            title="Upload media"
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path
                d="M12 16V5m0 0 4.5 4.5M12 5 7.5 9.5"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <path
                d="M4.5 15.5v2.75c0 .69.56 1.25 1.25 1.25h12.5c.69 0 1.25-.56 1.25-1.25V15.5"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
            </svg>
          </Link>
        </div>
      </div>
    </header>
  );
}
