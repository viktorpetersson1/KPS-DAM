/**
 * /collections/[id] — collection detail (zone B2).
 *
 * Asset grid (minimal thumb cards, duplicated locally — no coupling to the
 * asset-bank zone), per-asset remove, and the "Publish online" toggle:
 * ON mints a shares row (kind collection, 32-char base62 token) and shows
 * the copyable public /c/{token} URL; OFF revokes (sets revoked_at).
 * Viewers get the read-only view (no remove buttons, no publish panel).
 *
 * Task C (GAP 4) adds the INTERNAL sharing surface — "Share with people",
 * writing collection_members — plus the group chips telling you which folders
 * this collection is filed under. The two sharing models are deliberately
 * adjacent and clearly distinguished in the copy:
 *   Publish online   → anonymous /c/{token} link, anyone who has it
 *   Share with people → named colleagues, signed in, viewer/curator role
 */
import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";

import { CollectionDownloadAllButton } from "@/components/assets/BatchBar";
import { AssetThumbCard } from "@/components/collections/AssetThumbCard";
import { CopyButton } from "@/components/collections/CopyButton";
import { ShareWithPeople } from "@/components/collections/ShareWithPeople";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card, CardBody } from "@/components/ui/Card";
import { Input } from "@/components/ui/Input";
import {
  publishCollection,
  removeAssetFromCollection,
  unpublishCollection,
} from "@/lib/collections/actions";
import { getCollectionAccess } from "@/lib/collections/authz";
import {
  getCollectionDetail,
  listCollectionMembers,
  listGroupsForCollection,
  listShareCandidates,
  type CollectionMemberRow,
  type ShareCandidate,
} from "@/lib/collections/queries";
import { getIdentity } from "@/lib/collections/session";
import { UUID_RE } from "@/lib/collections/share";

import "@/components/collections/collections.css";

export default async function CollectionDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!UUID_RE.test(id)) notFound();

  const [identity, detail] = await Promise.all([getIdentity(), getCollectionDetail(id)]);
  if (!detail) notFound();

  const isEditor = identity !== null && identity.role !== "viewer";
  const share = detail.activeShare;

  /* Internal sharing (Task C): members + the people it can still go to.
     `canManageMembers` is owner-or-admin — see lib/collections/authz.ts; the
     server actions re-check it, this only decides what to render. */
  const access = await getCollectionAccess(detail.id, identity);
  const canManageMembers = access?.canManageMembers ?? false;
  const members: CollectionMemberRow[] = await listCollectionMembers(detail.id);
  const candidates: ShareCandidate[] = canManageMembers
    ? await listShareCandidates(detail.id, detail.ownerId)
    : [];
  const groups = await listGroupsForCollection(detail.id);

  // Absolute share URL for the copy field (local dev: http://localhost:3000).
  let shareUrl: string | null = null;
  if (share) {
    const h = await headers();
    const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
    const proto = h.get("x-forwarded-proto") ?? "http";
    shareUrl = `${proto}://${host}/c/${share.token}`;
  }

  const count = detail.assets.length;

  return (
    <main className="container">
      <p className="col-breadcrumb">
        <Link href="/collections">← Collections</Link>
      </p>

      <div className="col-toolbar">
        <div>
          <h1 className="col-title">{detail.name}</h1>
          <p className="col-meta">
            {count} {count === 1 ? "file" : "files"}
            {detail.ownerName ? ` · ${detail.ownerName}` : ""}
            {detail.description ? ` · ${detail.description}` : ""}
          </p>
          {/* Which groups (folders) this collection is filed under — a
              collection may sit in several, so these are chips, not a path. */}
          {groups.length > 0 && (
            <p className="col-chips">
              <span className="col-microlabel">In groups</span>
              {groups.map((group) => (
                <Link
                  key={group.id}
                  className="col-chip"
                  href={`/collections?view=groups&group=${group.id}`}
                >
                  {group.name}
                </Link>
              ))}
            </p>
          )}
        </div>
        {/* Task A2: batch zip download of every asset in the collection —
            same /api/download/zip endpoint + reason dialog as the asset bank. */}
        <CollectionDownloadAllButton
          assetIds={detail.assets.map((asset) => asset.assetId)}
        />
      </div>

      {isEditor && (
        <Card className="col-publish">
          <CardBody>
            {share && shareUrl ? (
              <div className="col-publish__row">
                <span className="col-publish__status">
                  <Badge variant="navy">Published online</Badge>
                  Anyone with the link can view
                  {share.allowDownload ? " and download" : ""}.
                </span>
                <span className="col-publish__url">
                  <Input
                    readOnly
                    value={shareUrl}
                    aria-label="Public share URL"
                  />
                  <CopyButton value={shareUrl} />
                  <Button
                    variant="ghost"
                    href={`/c/${share.token}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Open
                  </Button>
                </span>
                <form action={unpublishCollection.bind(null, detail.id)}>
                  <Button variant="ghost" type="submit">
                    Unpublish
                  </Button>
                </form>
              </div>
            ) : (
              <div className="col-publish__row">
                <span className="col-publish__status">
                  Not published — only signed-in portal users can see this collection.
                  Publishing creates a public link for clients (a new link every time).
                </span>
                <form action={publishCollection.bind(null, detail.id)}>
                  <Button type="submit">Publish online</Button>
                </form>
              </div>
            )}
          </CardBody>
        </Card>
      )}

      {/* Internal sharing (collection_members). Rendered for everyone — the
          summary line is public knowledge inside the portal — but only a
          manager gets the "Share with people" control, and every action in
          lib/collections/sharing-actions.ts re-checks that server-side. */}
      <ShareWithPeople
        collectionId={detail.id}
        canManage={canManageMembers}
        members={members}
        candidates={candidates}
      />

      {detail.assets.length === 0 ? (
        <div className="col-empty">
          This collection is empty. Add assets from the{" "}
          <Link href="/media">asset bank</Link> or the{" "}
          <Link href="/upload">upload page</Link>.
        </div>
      ) : (
        <div className="col-asset-grid">
          {detail.assets.map((asset) => (
            <AssetThumbCard
              key={asset.assetId}
              title={asset.title}
              filename={asset.originalFilename}
              thumbUrl={asset.thumbUrl}
              format={asset.format}
              action={
                isEditor ? (
                  <form action={removeAssetFromCollection.bind(null, detail.id, asset.assetId)}>
                    <button
                      type="submit"
                      className="col-thumb__remove"
                      title="Remove from collection"
                      aria-label={`Remove ${asset.title} from collection`}
                    >
                      <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                        <path
                          d="M2 2l8 8M10 2L2 10"
                          stroke="currentColor"
                          strokeWidth="1.5"
                          strokeLinecap="round"
                        />
                      </svg>
                    </button>
                  </form>
                ) : undefined
              }
            />
          ))}
        </div>
      )}
    </main>
  );
}
