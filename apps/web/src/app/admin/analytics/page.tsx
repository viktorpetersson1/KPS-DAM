/**
 * /admin/analytics — usage analytics dashboard (Task B2; PLAN.md Part 5
 * Phase 4 "Analytics: /admin/analytics dashboard, share-link opens, top
 * assets").
 *
 * Access: middleware guarantees a session; this page additionally requires
 * role 'admin' and redirects everyone else to the homepage (same policy as
 * /inbox). Server-rendered, read-only — data from lib/analytics/queries.
 *
 * Layout (house style — quiet cards, navy numbers, small-caps micro-labels):
 *   stat tiles → downloads-per-day SVG bar chart → top downloads + reason
 *   breakdown side by side → share-links table. Every section has an empty
 *   state; a dead DB degrades to a notice instead of a crash.
 */
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { auth } from "@/auth";
import { AssetThumb } from "@/components/assets/AssetThumb";
import { formatCount } from "@/lib/assets/format";
import {
  queryAnalyticsTotals,
  queryDownloadsPerDay,
  queryReasonBreakdown,
  queryShareLinks,
  queryTopDownloads,
  type AnalyticsTotals,
  type DayCount,
  type ReasonSlice,
  type ShareLinkRow,
  type TopDownloadItem,
} from "@/lib/analytics/queries";

import { BarChart } from "./_components/BarChart";

import "./analytics.css";

export const metadata: Metadata = {
  title: "Analytics — KPS World Brand Portal",
};

export const dynamic = "force-dynamic";

const EMPTY_DOWNLOADS =
  "No downloads yet — data appears as the team uses the portal.";

export default async function AnalyticsPage() {
  const session = await auth();
  if (session?.user?.role !== "admin") {
    redirect("/");
  }

  let totals: AnalyticsTotals | null = null;
  let perDay: DayCount[] = [];
  let top: TopDownloadItem[] = [];
  let reasons: ReasonSlice[] = [];
  let shareLinks: ShareLinkRow[] = [];
  let dbDown = false;
  try {
    [totals, perDay, top, reasons, shareLinks] = await Promise.all([
      queryAnalyticsTotals(),
      queryDownloadsPerDay(),
      queryTopDownloads(10),
      queryReasonBreakdown(),
      queryShareLinks(),
    ]);
  } catch (error) {
    console.error("[/admin/analytics] queries failed:", error);
    dbDown = true;
  }

  if (dbDown || totals === null) {
    return (
      <main className="container an-page">
        <div className="an-head">
          <h1 className="an-title">Analytics</h1>
          <span className="an-kicker">Admin</span>
        </div>
        <div className="an-empty">
          The database is not reachable. Start it with <code>npm run db:up</code>,
          run the migrations, then reload this page.
        </div>
      </main>
    );
  }

  const hasWindowDownloads = perDay.some((d) => d.count > 0);

  const tiles: { label: string; value: number }[] = [
    { label: "Downloads · 30 days", value: totals.downloads30d },
    { label: "Active users · 30 days", value: totals.activeUsers30d },
    { label: "Share opens · total", value: totals.shareOpens },
    { label: "Assets in the bank", value: totals.assetCount },
    { label: "Uploads · 30 days", value: totals.recentUploads30d },
  ];

  return (
    <main className="container an-page">
      <div className="an-head">
        <h1 className="an-title">Analytics</h1>
        <span className="an-kicker">Admin</span>
      </div>
      <p className="an-blurb">
        How the portal is being used — downloads, active users and public
        share-link reach.
      </p>

      {/* Stat tiles */}
      <div className="an-tiles">
        {tiles.map((tile) => (
          <div key={tile.label} className="an-tile">
            <span className="an-tile__value">{formatCount(tile.value)}</span>
            <span className="an-tile__label">{tile.label}</span>
          </div>
        ))}
      </div>

      {/* Downloads per day */}
      <section className="an-card" aria-labelledby="an-per-day">
        <h2 id="an-per-day" className="an-card__title">
          Downloads per day
        </h2>
        <p className="an-card__caption">Last 30 days, all variants.</p>
        {hasWindowDownloads ? (
          <BarChart data={perDay} />
        ) : (
          <div className="an-empty">{EMPTY_DOWNLOADS}</div>
        )}
      </section>

      <div className="an-grid an-grid--half">
        {/* Top downloads */}
        <section className="an-card" aria-labelledby="an-top-downloads">
          <h2 id="an-top-downloads" className="an-card__title">
            Top downloads
          </h2>
          <p className="an-card__caption">Most-downloaded assets, all time.</p>
          {top.length === 0 ? (
            <div className="an-empty">{EMPTY_DOWNLOADS}</div>
          ) : (
            <ol className="an-top">
              {top.map((item) => (
                <li key={item.assetId}>
                  <Link
                    href={`/media?mediaId=${item.assetId}`}
                    className="an-top__row"
                  >
                    <span className="an-top__rank">{item.rank}</span>
                    {item.hasThumb ? (
                      <span className="an-top__thumb">
                        <AssetThumb src={item.thumbUrl} alt="" />
                      </span>
                    ) : (
                      <span
                        className="an-top__thumb an-top__thumb--placeholder"
                        aria-hidden="true"
                      >
                        {item.ext}
                      </span>
                    )}
                    <span className="an-top__body">
                      <span className="an-top__name">{item.title}</span>
                      <span className="an-top__meta">
                        {item.subtypeLabel ?? item.assetType}
                      </span>
                    </span>
                    <span className="an-top__count">
                      {formatCount(item.downloads)}
                    </span>
                  </Link>
                </li>
              ))}
            </ol>
          )}
        </section>

        {/* Reason breakdown */}
        <section className="an-card" aria-labelledby="an-reasons">
          <h2 id="an-reasons" className="an-card__title">
            Download reasons
          </h2>
          <p className="an-card__caption">
            What downloads were recorded for, last 30 days.
          </p>
          {reasons.length === 0 ? (
            <div className="an-empty">{EMPTY_DOWNLOADS}</div>
          ) : (
            <ul className="an-reasons">
              {reasons.map((slice) => (
                <li key={slice.category}>
                  <div className="an-reason__head">
                    <span className="an-reason__label">{slice.label}</span>
                    <span className="an-reason__count">
                      {formatCount(slice.count)}
                    </span>
                  </div>
                  <div className="an-reason__track">
                    <div
                      className="an-reason__fill"
                      style={{ width: `${Math.max(2, slice.fraction * 100)}%` }}
                    />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {/* Share links */}
      <section
        className="an-card"
        aria-labelledby="an-share-links"
        style={{ marginTop: 16 }}
      >
        <h2 id="an-share-links" className="an-card__title">
          Share links
        </h2>
        <p className="an-card__caption">
          Public collection links and how often they are opened.
        </p>
        {shareLinks.length === 0 ? (
          <div className="an-empty">
            No share links yet — publish a collection to create one.
          </div>
        ) : (
          <div className="an-table-wrap">
            <table className="an-table">
              <thead>
                <tr>
                  <th>Collection</th>
                  <th>Link</th>
                  <th className="an-table__num">Views</th>
                  <th>Created</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {shareLinks.map((row) => (
                  <tr key={row.id}>
                    <td>{row.name}</td>
                    <td>
                      <span className="an-token">/c/{row.tokenPrefix}</span>
                    </td>
                    <td className="an-table__num">{formatCount(row.viewCount)}</td>
                    <td>{row.createdLabel}</td>
                    <td>
                      <span
                        className={
                          row.revoked ? "an-status an-status--revoked" : "an-status"
                        }
                      >
                        {row.revoked ? "Revoked" : "Active"}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  );
}
