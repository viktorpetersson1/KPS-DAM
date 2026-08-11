"use server";

/**
 * /news/admin server actions (Task A3) — ADMIN ONLY create/edit/delete of
 * news_posts. Plain-form contract (the admin page posts native <form>s):
 * saveNewsPostAction handles both create (no id) and edit (hidden id);
 * deleteNewsPostAction takes the hidden id. Errors round-trip as
 * /news/admin?error=… (matching the /inbox pattern).
 *
 * Slugs: minted from the title on create (uniquified with -2, -3 …), kept
 * stable on edit — published URLs must not rot when a title is tweaked.
 */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { eq, like } from "drizzle-orm";

import { assets, getDb, newsPosts } from "@kps-dam/core/db";

import { auth } from "@/auth";
import { getIdentity } from "@/lib/collections/session";
import { UUID_RE } from "@/lib/collections/share";

import { slugify } from "./markdown";

async function requireAdmin(): Promise<void> {
  const session = await auth();
  if (session?.user?.role !== "admin") {
    throw new Error("Admin access required.");
  }
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function finish(error?: string, editId?: string): never {
  revalidatePath("/news");
  revalidatePath("/news/admin");
  const params = new URLSearchParams();
  if (error) params.set("error", error);
  if (error && editId) params.set("edit", editId);
  const qs = params.toString();
  redirect(qs === "" ? "/news/admin" : `/news/admin?${qs}`);
}

/** Mint a slug that no existing post uses (base, base-2, base-3 …). */
async function uniqueSlug(title: string): Promise<string> {
  const db = getDb();
  const base = slugify(title);
  const taken = new Set(
    (
      await db
        .select({ slug: newsPosts.slug })
        .from(newsPosts)
        .where(like(newsPosts.slug, `${base}%`))
    ).map((r) => r.slug),
  );
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

export async function saveNewsPostAction(formData: FormData): Promise<void> {
  await requireAdmin();

  const id = String(formData.get("id") ?? "").trim();
  let error: string | undefined;
  try {
    if (id !== "" && !UUID_RE.test(id)) throw new Error("Invalid post id.");

    const title = String(formData.get("title") ?? "").trim();
    if (title === "") throw new Error("Give the post a title.");
    if (title.length > 300) throw new Error("Title is too long (max 300 characters).");

    const body = String(formData.get("body") ?? "").trim();
    if (body === "") throw new Error("Write something in the body.");

    const heroRaw = String(formData.get("heroAssetId") ?? "").trim();
    let heroAssetId: string | null = null;
    if (heroRaw !== "") {
      if (!UUID_RE.test(heroRaw)) throw new Error("Invalid hero image selection.");
      const db = getDb();
      const [hero] = await db
        .select({ id: assets.id })
        .from(assets)
        .where(eq(assets.id, heroRaw))
        .limit(1);
      if (!hero) throw new Error("The selected hero image no longer exists.");
      heroAssetId = hero.id;
    }

    const publish = formData.get("published") === "on";
    const db = getDb();

    if (id === "") {
      const identity = await getIdentity();
      await db.insert(newsPosts).values({
        slug: await uniqueSlug(title),
        title,
        body,
        heroAssetId,
        authorId: identity?.user.id ?? null,
        publishedAt: publish ? new Date() : null,
      });
    } else {
      const [existing] = await db
        .select({ id: newsPosts.id, publishedAt: newsPosts.publishedAt })
        .from(newsPosts)
        .where(eq(newsPosts.id, id))
        .limit(1);
      if (!existing) throw new Error("That post no longer exists.");
      await db
        .update(newsPosts)
        .set({
          title,
          body,
          heroAssetId,
          // First publish stamps now; re-saving a published post keeps its
          // original date; unticking unpublishes back to draft.
          publishedAt: publish ? (existing.publishedAt ?? new Date()) : null,
          updatedAt: new Date(),
        })
        .where(eq(newsPosts.id, id));
    }
  } catch (err) {
    error = message(err);
  }
  finish(error, id === "" ? undefined : id);
}

export async function deleteNewsPostAction(formData: FormData): Promise<void> {
  await requireAdmin();

  let error: string | undefined;
  try {
    const id = String(formData.get("id") ?? "").trim();
    if (!UUID_RE.test(id)) throw new Error("Invalid post id.");
    const deleted = await getDb()
      .delete(newsPosts)
      .where(eq(newsPosts.id, id))
      .returning({ id: newsPosts.id });
    if (deleted.length === 0) throw new Error("That post no longer exists.");
  } catch (err) {
    error = message(err);
  }
  finish(error);
}
