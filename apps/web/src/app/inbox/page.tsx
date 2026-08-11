/**
 * /inbox — ADMIN moderation queue for public dropzone submissions (Task A3;
 * PLAN.md Part 3 "Uploads/dropzone": quarantine → admin Inbox → bank).
 *
 * Access: middleware guarantees a session; this page additionally requires
 * role 'admin' and redirects everyone else to the homepage (viewers and
 * contributors have no moderation powers). Server-rendered: batches of
 * status='inbox' assets with submitter/date/message, thumbnails where the
 * inline sharp pass produced one, and plain-form actions (approve with
 * optional company/sub-type quick-select · reject with confirm) posting to
 * the admin-gated server actions in lib/inbox/actions.
 */
import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { auth } from "@/auth";
import { AssetThumb } from "@/components/assets/AssetThumb";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { Select } from "@/components/ui/Select";
import {
  approveAssetAction,
  approveBatchAction,
  rejectAssetAction,
  rejectBatchAction,
} from "@/lib/inbox/actions";
import {
  listInboxBatches,
  listSubtypeOptions,
  type InboxBatch,
  type SubtypeOption,
} from "@/lib/inbox/queries";

import { ConfirmSubmit } from "./ConfirmSubmit";

import "./inbox.css";

export const metadata: Metadata = {
  title: "Inbox — KPS World Brand Portal",
};

export const dynamic = "force-dynamic";

const TYPE_LABELS: Record<string, string> = {
  photography: "Photography",
  presentation: "Presentation",
  document: "Document",
  video: "Video",
  graphic: "Graphic",
  audio: "Audio",
};

export default async function InboxPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await auth();
  if (session?.user?.role !== "admin") {
    redirect("/");
  }

  const sp = await searchParams;
  const errorParam = typeof sp.error === "string" ? sp.error : undefined;

  let batches: InboxBatch[] = [];
  let subtypes: SubtypeOption[] = [];
  let dbDown = false;
  try {
    [batches, subtypes] = await Promise.all([listInboxBatches(), listSubtypeOptions()]);
  } catch (error) {
    console.error("[/inbox] queries failed:", error);
    dbDown = true;
  }

  const pendingCount = batches.reduce((n, b) => n + b.assets.length, 0);

  return (
    <main className="container ib-page">
      <div className="ib-head">
        <h1 className="ib-title">Inbox</h1>
        {pendingCount > 0 && <Badge variant="navy">{pendingCount} pending</Badge>}
      </div>
      <p className="ib-sub">
        Files sent through the public &ldquo;Share your files&rdquo; page wait here until
        an admin approves them into the asset bank or rejects them.
      </p>

      {errorParam && <p className="ib-error" role="alert">{errorParam}</p>}

      {dbDown ? (
        <div className="ib-empty">
          The database is not reachable — start it with <code>npm run db:up</code> and
          reload.
        </div>
      ) : pendingCount === 0 ? (
        <div className="ib-empty">
          Nothing waiting for review. New dropzone submissions will appear here.
        </div>
      ) : (
        batches
          .filter((batch) => batch.assets.length > 0)
          .map((batch) => (
            <Card key={batch.id ?? "no-batch"} className="ib-batch">
              <div className="ib-batch__head">
                <div className="ib-batch__who">
                  <span className="ib-kicker">
                    {batch.source === "dropzone" ? "Share your files" : batch.source} ·{" "}
                    {batch.createdAtLabel}
                  </span>
                  <span className="ib-batch__name">
                    {batch.submitterName ?? "Unknown submitter"}
                  </span>
                  {batch.submitterEmail && (
                    <span className="ib-batch__meta">{batch.submitterEmail}</span>
                  )}
                  {batch.note && <p className="ib-batch__note">{batch.note}</p>}
                </div>

                {batch.id && (
                  <div className="ib-batch__actions">
                    <form action={approveBatchAction}>
                      <input type="hidden" name="batchId" value={batch.id} />
                      <button type="submit" className="btn btn--primary ib-btn-sm">
                        Approve all
                      </button>
                    </form>
                    <form action={rejectBatchAction}>
                      <input type="hidden" name="batchId" value={batch.id} />
                      <ConfirmSubmit
                        className="btn btn--ghost ib-btn-sm ib-reject"
                        confirmText={`Reject and delete all ${batch.assets.length} file(s) in this batch? This cannot be undone.`}
                      >
                        Reject all
                      </ConfirmSubmit>
                    </form>
                  </div>
                )}
              </div>

              <div className="ib-assets">
                {batch.assets.map((asset) => (
                  <div key={asset.id} className="ib-asset">
                    {asset.thumbUrl ? (
                      <span className="ib-asset__thumb">
                        <AssetThumb src={asset.thumbUrl} alt="" />
                      </span>
                    ) : (
                      <span className="ib-asset__thumb ib-asset__thumb--empty">
                        {asset.format}
                      </span>
                    )}

                    <div className="ib-asset__info">
                      <span className="ib-asset__title" title={asset.originalFilename}>
                        {asset.title}
                      </span>
                      <span className="ib-asset__meta">
                        {asset.format} · {asset.bytesLabel} ·{" "}
                        {TYPE_LABELS[asset.assetType] ?? asset.assetType}
                        {asset.deriveStatus === "pending" && " · preview pending"}
                      </span>
                    </div>

                    <div className="ib-asset__actions">
                      <form action={approveAssetAction} className="ib-asset__actions">
                        <input type="hidden" name="assetId" value={asset.id} />
                        <Select name="company" defaultValue={asset.company} aria-label="Company">
                          <option value="kps">KPS</option>
                          <option value="mart">Mart</option>
                        </Select>
                        {/* All sub-types, grouped by parent type: picking one
                            from another group deliberately reclassifies the
                            asset (mutation aligns asset_type to the parent). */}
                        <Select name="subtypeId" defaultValue="" aria-label="Sub-type">
                          <option value="">Sub-type —</option>
                          {Object.entries(TYPE_LABELS).map(([type, label]) => {
                            const group = subtypes.filter((s) => s.assetType === type);
                            return group.length > 0 ? (
                              <optgroup key={type} label={label}>
                                {group.map((s) => (
                                  <option key={s.id} value={s.id}>
                                    {s.label}
                                  </option>
                                ))}
                              </optgroup>
                            ) : null;
                          })}
                        </Select>
                        <button type="submit" className="btn btn--primary ib-btn-sm">
                          Approve
                        </button>
                      </form>
                      <form action={rejectAssetAction}>
                        <input type="hidden" name="assetId" value={asset.id} />
                        <ConfirmSubmit
                          className="btn btn--ghost ib-btn-sm ib-reject"
                          confirmText={`Reject and delete "${asset.title}"? This cannot be undone.`}
                        >
                          Reject
                        </ConfirmSubmit>
                      </form>
                    </div>
                  </div>
                ))}
              </div>
            </Card>
          ))
      )}
    </main>
  );
}
