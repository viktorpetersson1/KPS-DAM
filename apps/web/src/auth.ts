/**
 * Auth.js v5 configuration — Entra ID SSO + local dev sign-in
 * (PLAN.md Part 3 — Auth; Part 4 REVISED — local-first before AWS).
 *
 * Providers are conditional on env so the app runs TODAY, before the Entra
 * app registration lands:
 *
 * - `microsoft-entra-id` is registered ONLY when AUTH_MICROSOFT_ENTRA_ID_ID
 *   is set. Tenant-locked (issuer pins the KPS tenant; no other Microsoft
 *   accounts can sign in). Roles come from Entra **App Roles**
 *   (admin / contributor / viewer) assigned to the dam-* security groups in
 *   the app registration — they arrive in the ID token's `roles` claim and
 *   are copied onto our JWT.
 * - "Dev sign-in" (Credentials, id `dev`) is registered ONLY when AUTH_DEV=1:
 *   email + role (admin / contributor / viewer), deliberately NO password.
 *   authorize() additionally refuses in production unless AUTH_DEV=1 is
 *   still explicitly set — the dev provider can never be silently active in
 *   prod. This doubles as the break-glass path (PLAN: vaulted credentials
 *   provider) until the Phase 1 user sync hardens it.
 *
 * - JWT session strategy: no session table, Lambda-friendly.
 * - `trustHost: true`: local dev serves plain http://localhost; on AWS,
 *   CloudFront/Lambda forward the host header, which Auth.js must trust.
 * - Session contract (middleware and pages depend on it — do not change):
 *   `session.user.role` (PortalRole, default "viewer") and
 *   `session.user.oid` (Entra object id; undefined for dev sign-ins).
 *
 * Env (local: apps/web/.env.local.example; AWS: sst.config.ts secrets):
 *   AUTH_SECRET, AUTH_DEV, AUTH_MICROSOFT_ENTRA_ID_ID,
 *   AUTH_MICROSOFT_ENTRA_ID_SECRET, AUTH_MICROSOFT_ENTRA_ID_ISSUER
 *   (https://login.microsoftonline.com/<tenant-id>/v2.0).
 */
import NextAuth from "next-auth";
import type { Provider } from "next-auth/providers";
import Credentials from "next-auth/providers/credentials";
import MicrosoftEntraID from "next-auth/providers/microsoft-entra-id";

export type PortalRole = "admin" | "contributor" | "viewer";

/** All portal roles — matches users.role (user_role enum) in @kps-dam/core. */
export const PORTAL_ROLES = [
  "admin",
  "contributor",
  "viewer",
] as const satisfies readonly PortalRole[];

declare module "next-auth" {
  interface Session {
    user: {
      name?: string | null;
      email?: string | null;
      image?: string | null;
      /** Entra object id — joins to users.entra_oid. */
      oid?: string;
      role: PortalRole;
    };
  }
  /** Lets the dev Credentials authorize() hand its role to the jwt callback. */
  interface User {
    role?: PortalRole;
  }
}

const providers: Provider[] = [];

/* Entra ID SSO — activates the moment the IT app registration lands. */
if (process.env.AUTH_MICROSOFT_ENTRA_ID_ID) {
  providers.push(
    MicrosoftEntraID({
      clientId: process.env.AUTH_MICROSOFT_ENTRA_ID_ID,
      clientSecret: process.env.AUTH_MICROSOFT_ENTRA_ID_SECRET,
      issuer: process.env.AUTH_MICROSOFT_ENTRA_ID_ISSUER,
    }),
  );
}

/* Local dev sign-in — explicit opt-in via AUTH_DEV=1, never on by default. */
if (process.env.AUTH_DEV === "1") {
  providers.push(
    Credentials({
      id: "dev",
      name: "Dev sign-in",
      credentials: {
        email: { label: "Email", type: "email", placeholder: "you@kpsworld.com" },
        role: {
          label: "Role (admin / contributor / viewer)",
          // A custom sign-in page should render this as a real <select> over
          // PORTAL_ROLES; Auth.js's built-in page degrades unknown input
          // types to a text field, where any of the three values works.
          type: "select",
          placeholder: "viewer",
        },
      },
      authorize(credentials) {
        // Defense in depth: registration above already requires AUTH_DEV=1,
        // but in production refuse unless AUTH_DEV=1 is STILL explicitly set
        // at authorize time — never silently active in prod.
        if (process.env.NODE_ENV === "production" && process.env.AUTH_DEV !== "1") {
          return null;
        }

        const rawRole =
          typeof credentials?.role === "string"
            ? credentials.role.trim().toLowerCase()
            : "";
        // Blank → least privilege; anything else must be a known role.
        const role: PortalRole | undefined =
          rawRole === "" ? "viewer" : PORTAL_ROLES.find((r) => r === rawRole);
        if (!role) {
          return null;
        }

        const rawEmail =
          typeof credentials?.email === "string"
            ? credentials.email.trim().toLowerCase()
            : "";
        const email = rawEmail === "" ? `dev-${role}@kps.local` : rawEmail;

        // NO password by design — gated by the AUTH_DEV guards above.
        return { id: `dev-${role}`, name: `Dev ${role}`, email, role };
      },
    }),
  );
}

export const { handlers, auth, signIn, signOut } = NextAuth({
  session: { strategy: "jwt" },
  trustHost: true,
  providers,
  callbacks: {
    jwt({ token, user, profile }) {
      // Entra first sign-in: lift oid + App Role from the ID-token profile.
      if (profile) {
        token.oid = (profile as { oid?: string }).oid;
        const roles = (profile as { roles?: string[] }).roles ?? [];
        token.role = PORTAL_ROLES.find((r) => roles.includes(r)) ?? "viewer";
      }
      // Dev credentials first sign-in: authorize() put the role straight on
      // the user (no OAuth profile on this path). Entra users never carry
      // user.role, so this cannot override the App-Role mapping above.
      if (user?.role) {
        token.role = user.role;
      }
      return token;
    },
    session({ session, token }) {
      session.user.oid = token.oid as string | undefined;
      session.user.role = (token.role as PortalRole | undefined) ?? "viewer";
      return session;
    },
  },
});
