/**
 * Auth boundary for the KPS DAM portal (PLAN.md Part 3 — Auth).
 *
 * Model: DEFAULT-DENY. Every route requires an Entra ID session (Auth.js v5,
 * JWT strategy) unless it matches an explicit public pattern below. The
 * anonymous-crawler check in PLAN.md Part 7 ("no gated route leaks without a
 * session") is a direct test of this file.
 *
 * Public surface (the client-facing product):
 *   /c/:token        — published collection share pages (128-bit share tokens)
 *   /f/:publicId     — permanent public file links ("link-to-file" parity)
 *   /share-files     — public upload dropzone (Turnstile-gated in the page itself)
 *   /api/public/*    — anonymous API surface backing the pages above
 *   /api/auth/*      — Auth.js endpoints (must be reachable to sign IN)
 *   /_next/*, /favicon* — framework internals / icons
 *
 * Legacy Bynder URLs (PLAN.md Part 4 — 385 live public links must survive):
 *   /share/:guid, /web/:hash/:slug, /account/login
 * The middleware only lets these THROUGH; the 301 lookup against the
 * `legacy_links` table happens in a route handler (DB access does not belong
 * in middleware).
 *
 * NOTE: `@/auth` (the Auth.js v5 config with the `microsoft-entra-id`
 * provider, tenant-locked, Entra App Roles → role claim) is scaffolded
 * separately as `src/auth.ts`. This file only consumes its `auth` wrapper.
 */
import { NextResponse } from "next/server";

import { auth } from "@/auth";

/**
 * Routes that never require a session. Order does not matter; first match wins
 * only in the sense that any match short-circuits the auth check.
 */
const PUBLIC_PATTERNS: RegExp[] = [
  /^\/c\/[^/]+/, //          /c/:token — public collection shares
  /^\/f\/[^/]+/, //          /f/:publicId(/:variant) — permanent public file links
  // Derivative renditions (thumbs/previews) are servable without a session —
  // "link-to-file"/embed parity. The route handler
  // (app/api/files/[...key]/route.ts) is authoritative: originals/* under the
  // same route STILL require a session there, so this exemption exposes
  // derivatives only. Share pages use /api/public/c/{token}/* instead (token
  // re-validated per request → revocation cuts those off immediately).
  /^\/api\/files\/derivatives\//,
  /^\/share-files(?:\/|$)/, // public upload dropzone
  /^\/api\/public(?:\/|$)/, // anonymous API (share pages, dropzone presign)
  /^\/api\/auth(?:\/|$)/, //  Auth.js sign-in/callback/session endpoints
  /^\/_next\//, //            Next.js internals (also excluded via matcher below)
  /^\/favicon/, //            /favicon.ico and friends
  /^\/fonts\//, //            webfonts — see note below
  /^\/brand\//, //            logo + hero imagery used by public share pages
];

/**
 * Why /fonts must be public: browsers fetch @font-face files ANONYMOUSLY
 * (no cookies), even same-origin. Behind default-deny they 302 to sign-in,
 * the face silently never loads, and every surface falls back to a system
 * font — which is exactly the "why does the type look heavy?" bug. Fonts and
 * brand marks carry nothing confidential; the asset bank stays gated.
 */

/**
 * Old Bynder URL shapes still circulating in client inboxes and on
 * kpsworld.com. Allowed through anonymously; a route handler resolves each
 * against `legacy_links` and 301s to the new /c/:token (or 404s + logs the
 * miss — PLAN.md post-cutover monitoring).
 */
const LEGACY_BYNDER_PATTERNS: RegExp[] = [
  /^\/share\/[^/]+\/?$/, //       /share/{GUID}
  /^\/web\/[^/]+\/[^/]+\/?$/, //  /web/{hash}/{slug}
  /^\/account\/login\/?$/, //     old Bynder sign-in → 301 to our sign-in page
];

function isPublicPath(pathname: string): boolean {
  return (
    PUBLIC_PATTERNS.some((pattern) => pattern.test(pathname)) ||
    LEGACY_BYNDER_PATTERNS.some((pattern) => pattern.test(pathname))
  );
}

/**
 * Auth.js v5 middleware wrapper: `auth()` populates `req.auth` with the
 * decoded session (or null) without a DB round-trip (JWT strategy), then our
 * callback decides pass / redirect.
 */
export default auth((req) => {
  const { pathname, search } = req.nextUrl;

  // Anonymous surface — no session required.
  if (isPublicPath(pathname)) {
    return NextResponse.next();
  }

  // Everything else is the gated portal.
  if (!req.auth) {
    const signInUrl = new URL("/api/auth/signin", req.nextUrl.origin);
    // Round-trip the intended destination so Entra sign-in lands the user
    // back where they started (deep links like /media?mediaId=… must survive).
    signInUrl.searchParams.set("callbackUrl", pathname + search);
    return NextResponse.redirect(signInUrl);
  }

  return NextResponse.next();
});

/**
 * Matcher: run the middleware on everything except Next's immutable static
 * output and image optimizer — those are content-addressed and public by
 * design, and skipping them here avoids an auth check per chunk request.
 * (/_next is ALSO listed in PUBLIC_PATTERNS as defense in depth in case this
 * matcher is later edited.)
 */
export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
