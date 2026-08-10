/**
 * /c/[token] — PUBLIC collection share page (no session; middleware exempts
 * /c/*). This is what clients receive: branded header WITHOUT portal nav
 * (logo + collection title only), read-only thumb grid, per-asset download
 * (renditions only — allow_original is false on minted shares). Dead tokens
 * (unknown / revoked / expired) 404 to the branded not-found page.
 *
 * Files are served through /api/public/c/{token}/… (this zone) — every byte
 * re-validates the token, so revoking a share cuts off images immediately.
 * shares.view_count increments fire-and-forget via after() (never blocks or
 * breaks the response), plus a `share_open` analytics event.
 */
import { notFound } from "next/navigation";
import { after } from "next/server";
import { cache } from "react";

import { sql } from "drizzle-orm";
import { eq } from "drizzle-orm";

import { events, getDb, shares } from "@kps-dam/core/db";

import { AssetThumbCard } from "@/components/collections/AssetThumbCard";
import { Logo } from "@/components/shell/Logo";
import { loadPublicCollection } from "@/lib/collections/queries";

import "@/components/collections/collections.css";

// Live data every request: revocation and view counts must not be cached.
export const dynamic = "force-dynamic";

/** Dedupe the loader between generateMetadata and the page render. */
const loadShared = cache(loadPublicCollection);

export async function generateMetadata({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const data = await loadShared(token);
  return {
    title: data
      ? `${data.name} — KPS World Brand Portal`
      : "Shared collection — KPS World Brand Portal",
    robots: { index: false },
  };
}

export default async function PublicCollectionPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const data = await loadShared(token);
  if (!data) notFound();

  // Fire-and-forget analytics after the response is sent.
  after(async () => {
    try {
      const db = getDb();
      await db
        .update(shares)
        .set({ viewCount: sql`${shares.viewCount} + 1` })
        .where(eq(shares.id, data.shareId));
      await db.insert(events).values({ type: "share_open", shareId: data.shareId });
    } catch {
      // Analytics must never break a client-facing page.
    }
  });

  const count = data.assets.length;

  return (
    <>
      <header className="pub-header">
        <div className="container pub-header__inner">
          <span className="pub-header__brand">
            <Logo />
          </span>
          <span className="pub-header__divider" aria-hidden="true" />
          <h1 className="pub-header__title">{data.name}</h1>
        </div>
      </header>

      <main className="container pub-main">
        <p className="pub-meta">
          {count} {count === 1 ? "file" : "files"}
          {data.description ? ` · ${data.description}` : ""}
        </p>

        {count === 0 ? (
          <div className="col-empty">This collection is currently empty.</div>
        ) : (
          <div className="col-asset-grid">
            {data.assets.map((asset) => (
              <AssetThumbCard
                key={asset.assetId}
                title={asset.title}
                filename={asset.filename}
                thumbUrl={
                  asset.hasThumb
                    ? `/api/public/c/${token}/thumb/${asset.assetId}`
                    : null
                }
                format={asset.format}
                action={
                  data.allowDownload ? (
                    <a
                      className="col-download"
                      href={`/api/public/c/${token}/download/${asset.assetId}`}
                    >
                      Download
                    </a>
                  ) : undefined
                }
              />
            ))}
          </div>
        )}
      </main>

      <footer className="pub-footer">
        Shared via the KPS World Brand Portal · © {new Date().getFullYear()} KPS
      </footer>
    </>
  );
}
