/**
 * /news/admin — ADMIN news management (Task A3): create, edit, delete posts.
 *
 * Access: middleware guarantees a session; role must be 'admin' or the page
 * redirects to /news. Server-rendered plain forms posting to the admin-gated
 * server actions in lib/news/actions:
 *   - left: every post (drafts included) with Edit / Delete
 *   - right: the editor — creating by default, or pre-filled for ?edit={id}
 * Body is a plain textarea (markdown-ish: ## headings + blank-line
 * paragraphs); hero image is a simple select over recent image assets
 * (task spec — no picker UI yet).
 */
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { auth } from "@/auth";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { Select } from "@/components/ui/Select";
import { deleteNewsPostAction, saveNewsPostAction } from "@/lib/news/actions";
import {
  listAllNewsForAdmin,
  listRecentImageAssets,
  type AdminNewsRow,
  type HeroAssetOption,
} from "@/lib/news/queries";
import { UUID_RE } from "@/lib/collections/share";

import { ConfirmSubmit } from "../../inbox/ConfirmSubmit";

import "../news.css";

export const metadata: Metadata = {
  title: "News admin — KPS World Brand Portal",
};

export const dynamic = "force-dynamic";

export default async function NewsAdminPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await auth();
  if (session?.user?.role !== "admin") {
    redirect("/news");
  }

  const sp = await searchParams;
  const errorParam = typeof sp.error === "string" ? sp.error : undefined;
  const editId =
    typeof sp.edit === "string" && UUID_RE.test(sp.edit) ? sp.edit : undefined;

  let posts: AdminNewsRow[] = [];
  let heroOptions: HeroAssetOption[] = [];
  let dbDown = false;
  try {
    [posts, heroOptions] = await Promise.all([
      listAllNewsForAdmin(),
      listRecentImageAssets(),
    ]);
  } catch (error) {
    console.error("[/news/admin] queries failed:", error);
    dbDown = true;
  }

  const editing = editId ? (posts.find((p) => p.id === editId) ?? null) : null;

  return (
    <main className="container nw-page">
      <div className="nw-head">
        <h1 className="nw-title">News admin</h1>
        <Link href="/news" className="nav-link">
          View the news page
        </Link>
      </div>

      {errorParam && <p className="nw-error" role="alert">{errorParam}</p>}

      {dbDown ? (
        <div className="nw-empty">
          The database is not reachable — start it with <code>npm run db:up</code> and
          reload.
        </div>
      ) : (
        <div className="nw-admin">
          {/* ---------------- posts list ---------------- */}
          <div className="nw-admin__list">
            <span className="nw-kicker">
              {posts.length} {posts.length === 1 ? "post" : "posts"}
            </span>
            {posts.length === 0 && (
              <div className="nw-empty">No posts yet — write the first one.</div>
            )}
            {posts.map((post) => (
              <Card key={post.id} className="nw-admin-row">
                <div className="nw-admin-row__info">
                  <span className="nw-admin-row__title">{post.title}</span>
                  <span className="nw-admin-row__meta">
                    {post.isPublished ? `Published ${post.dateLabel}` : "Draft"} · /news/
                    {post.slug}
                  </span>
                </div>
                <div className="nw-admin-row__actions">
                  {!post.isPublished && <Badge>Draft</Badge>}
                  <Link
                    href={`/news/admin?edit=${post.id}`}
                    className="btn btn--ghost nw-btn-sm"
                  >
                    Edit
                  </Link>
                  <form action={deleteNewsPostAction}>
                    <input type="hidden" name="id" value={post.id} />
                    <ConfirmSubmit
                      className="btn btn--ghost nw-btn-sm nw-danger"
                      confirmText={`Delete "${post.title}"? This cannot be undone.`}
                    >
                      Delete
                    </ConfirmSubmit>
                  </form>
                </div>
              </Card>
            ))}
          </div>

          {/* ---------------- editor ---------------- */}
          <Card>
            <form action={saveNewsPostAction} className="nw-form" key={editing?.id ?? "new"}>
              <h2 className="nw-form__title">
                {editing ? "Edit post" : "New post"}
              </h2>
              {editing && <input type="hidden" name="id" value={editing.id} />}

              <div className="nw-field">
                <label className="nw-label" htmlFor="nw-post-title">
                  Title
                </label>
                <input
                  id="nw-post-title"
                  name="title"
                  className="input"
                  required
                  maxLength={300}
                  defaultValue={editing?.title ?? ""}
                />
              </div>

              <div className="nw-field">
                <label className="nw-label" htmlFor="nw-post-body">
                  Body
                </label>
                <textarea
                  id="nw-post-body"
                  name="body"
                  className="input nw-textarea"
                  required
                  defaultValue={editing?.body ?? ""}
                />
                <p className="nw-hint">
                  Plain text. Start a line with <code>## </code> for a section heading;
                  separate paragraphs with a blank line.
                </p>
              </div>

              <div className="nw-field">
                <label className="nw-label" htmlFor="nw-post-hero">
                  Hero image <span style={{ opacity: 0.6 }}>(optional)</span>
                </label>
                <Select
                  id="nw-post-hero"
                  name="heroAssetId"
                  defaultValue={editing?.heroAssetId ?? ""}
                >
                  <option value="">— None —</option>
                  {heroOptions.map((asset) => (
                    <option key={asset.id} value={asset.id}>
                      {asset.title}
                    </option>
                  ))}
                </Select>
                <p className="nw-hint">Recent images from the asset bank.</p>
              </div>

              <label className="nw-check">
                <input
                  type="checkbox"
                  name="published"
                  defaultChecked={editing ? editing.isPublished : true}
                />
                Published (visible on /news)
              </label>

              <div className="nw-form__actions">
                <button type="submit" className="btn btn--primary">
                  {editing ? "Save changes" : "Create post"}
                </button>
                {editing && (
                  <Link href="/news/admin" className="btn btn--ghost">
                    Cancel
                  </Link>
                )}
              </div>
            </form>
          </Card>
        </div>
      )}
    </main>
  );
}
