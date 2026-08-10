/**
 * Session → users-row resolution for zone B2 (collections / shares / upload).
 *
 * The Auth.js session (JWT — see src/auth.ts) carries email + role but no DB
 * id. Ownership (collections.owner_id), share provenance (shares.created_by)
 * and upload provenance (assets.uploaded_by) all need a `users` row, so this
 * module resolves the session to one — creating it on first touch, which is
 * exactly the dev-credentials flow until the Entra user sync lands (task:
 * "resolving the users row by email or creating dev user").
 *
 * Authorization contract: the ROLE comes from the session (auth.ts is the
 * source of truth — Entra App Roles later), not from the stored row; the row
 * is identity/provenance only. Viewer role is READ-ONLY (task rule) —
 * mutations must go through requireEditor().
 */
import { eq } from "drizzle-orm";

import { getDb, users } from "@kps-dam/core/db";

import { auth, type PortalRole } from "@/auth";

export type DbUser = typeof users.$inferSelect;

export interface Identity {
  /** The persisted users row (created on first touch). */
  user: DbUser;
  /** Effective role from the session JWT (Entra App Roles / dev sign-in). */
  role: PortalRole;
}

/** Resolve the current session to a users row, or null when signed out. */
export async function getIdentity(): Promise<Identity | null> {
  const session = await auth();
  if (!session?.user) return null;
  const email = session.user.email?.trim().toLowerCase();
  if (!email) return null;
  const role: PortalRole = session.user.role ?? "viewer";
  const db = getDb();

  const [existing] = await db.select().from(users).where(eq(users.email, email)).limit(1);
  if (existing) {
    if (existing.role !== role) {
      // Dev sign-in lets the same email pick a different role per session —
      // keep the stored row in step so admin views stay believable.
      await db.update(users).set({ role }).where(eq(users.id, existing.id));
      return { user: { ...existing, role }, role };
    }
    return { user: existing, role };
  }

  const [created] = await db
    .insert(users)
    .values({ email, displayName: session.user.name ?? email, role })
    .onConflictDoNothing({ target: users.email })
    .returning();
  if (created) return { user: created, role };

  // Lost a concurrent-provision race — the row exists now.
  const [raced] = await db.select().from(users).where(eq(users.email, email)).limit(1);
  return raced ? { user: raced, role } : null;
}

export async function requireIdentity(): Promise<Identity> {
  const identity = await getIdentity();
  if (!identity) {
    // Middleware gates every non-public route, so this only trips if a
    // session evaporates mid-request.
    throw new Error("Not signed in.");
  }
  return identity;
}

/** Task rule: viewer role is read-only — every mutation calls this first. */
export async function requireEditor(): Promise<Identity> {
  const identity = await requireIdentity();
  if (identity.role === "viewer") {
    throw new Error("Your account is view-only. Ask an admin for contributor access.");
  }
  return identity;
}
