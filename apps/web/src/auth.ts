/**
 * Auth.js v5 configuration — Entra ID SSO (PLAN.md Part 3 — Auth).
 *
 * - Tenant-locked `microsoft-entra-id` provider (issuer pins the KPS tenant;
 *   no other Microsoft accounts can sign in).
 * - JWT session strategy: no session table, Lambda-friendly.
 * - Roles come from Entra **App Roles** (admin / contributor / viewer) assigned
 *   to the dam-* security groups in the app registration — they arrive in the
 *   ID token's `roles` claim and are copied onto our session.
 * - Break-glass local admin (PLAN: credentials provider, vaulted password) is
 *   deliberately NOT scaffolded yet — add in Phase 1 alongside the user sync.
 *
 * Env (see sst.config.ts secrets): AUTH_SECRET, AUTH_MICROSOFT_ENTRA_ID_ID,
 * AUTH_MICROSOFT_ENTRA_ID_SECRET, AUTH_MICROSOFT_ENTRA_ID_ISSUER
 * (https://login.microsoftonline.com/<tenant-id>/v2.0).
 */
import NextAuth from "next-auth";
import MicrosoftEntraID from "next-auth/providers/microsoft-entra-id";

export type PortalRole = "admin" | "contributor" | "viewer";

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
}

export const { handlers, auth, signIn, signOut } = NextAuth({
  session: { strategy: "jwt" },
  providers: [
    MicrosoftEntraID({
      clientId: process.env.AUTH_MICROSOFT_ENTRA_ID_ID,
      clientSecret: process.env.AUTH_MICROSOFT_ENTRA_ID_SECRET,
      issuer: process.env.AUTH_MICROSOFT_ENTRA_ID_ISSUER,
    }),
  ],
  callbacks: {
    jwt({ token, profile }) {
      // First sign-in: lift oid + App Role from the Entra ID token profile.
      if (profile) {
        token.oid = (profile as { oid?: string }).oid;
        const roles = (profile as { roles?: string[] }).roles ?? [];
        token.role = (["admin", "contributor", "viewer"] as const).find((r) =>
          roles.includes(r),
        ) ?? "viewer";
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
