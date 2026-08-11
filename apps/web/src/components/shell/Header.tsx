/**
 * Portal header — Bynder parity (design-tokens.md "Shape & layout"):
 * white bar · KPS diamond logo left (links home) · Home/Assets/Collections nav
 * with active pill · centered search (plain GET form → /media?q=, works
 * without JS) · notification bell · user name + sign-out · navy "Upload media".
 *
 * Server component: reads the session via auth() (Auth.js v5, JWT strategy —
 * no DB round-trip) and hosts the sign-out server action. Active-nav state
 * lives in the small NavLinks client island.
 */
import Link from "next/link";

import { auth, signOut } from "@/auth";
import { listCollectionOptions } from "@/lib/collections/queries";
import { getNotificationFeed } from "@/lib/notifications/queries";
import { EMPTY_FEED, type NotificationFeed } from "@/lib/notifications/types";

import { Logo } from "./Logo";
import { NavLinks } from "./NavLinks";
import { NotificationBell } from "./NotificationBell";
import { UploadModal } from "./UploadModal";
import { UserMenu } from "./UserMenu";

export async function Header() {
  const session = await auth();
  const user = session?.user;

  // Options for the upload modal's "add to collection" select. DB-down must
  // never break the header — the form degrades to no options.
  let collections: Array<{ id: string; name: string }> = [];
  // Notification feed for the bell (own rows + broadcasts, unread count).
  // Same rule: a DB hiccup renders an empty bell, never a broken header.
  let notifications: NotificationFeed = EMPTY_FEED;
  if (user) {
    try {
      collections = await listCollectionOptions();
    } catch {
      /* DB starting/down — header still renders */
    }
    try {
      notifications = await getNotificationFeed();
    } catch {
      /* DB starting/down — bell renders empty */
    }
  }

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

        {/* Centred segmented toggle (absolute centre — see globals.css) */}
        <NavLinks />

        <div className="site-header__actions">
          {/* Global search — right-aligned (Viktor 2026-08-10). Native GET
              form so the header needs no JS; /media reads ?q=. */}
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
                placeholder="Search or describe an asset"
                aria-label="Search assets"
                className="input search-box__input"
                autoComplete="off"
              />
            </form>
          </div>
          {/* Notification centre — signed-in only (anonymous share pages and
              the dropzone have nothing to notify). */}
          {user && (
            <NotificationBell
              initialItems={notifications.items}
              initialUnread={notifications.unread}
            />
          )}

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

          {/* Round upload CTA → opens the centred upload modal (no nav) */}
          <UploadModal
            collections={collections}
            canUpload={(user?.role ?? "viewer") !== "viewer"}
          />
        </div>
      </div>
    </header>
  );
}
