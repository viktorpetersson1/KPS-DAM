# kps-dam — KPS World Brand Portal (in-house rebuild)

In-house replacement for brand.kpsworld.com (currently Bynder). Approved plan: `docs/PLAN.md`.
Audit date 2026-08-10 · 12,207 assets · 388 collections (385 public) · target AWS me-central-1.

## Monorepo layout

```
sst.config.ts          — entire AWS topology as code (SST v3): S3, CloudFront, Lambda app,
                         RDS Postgres, SQS, Fargate worker, WAF
packages/core/         — shared: Drizzle schema (the contract between app/worker/migration)
apps/web/              — Next.js 15 portal (App Router; middleware.ts = auth boundary)
apps/worker/           — media derivative pipeline (Docker: libvips+libheif, ImageMagick,
                         Ghostscript, LibreOffice, ffmpeg, poppler, exiftool)
apps/migrate/          — Bynder Step-0 raw exporter + ETL (runnable today, zero deps)
docs/PLAN.md           — approved audit + architecture + migration plan
docs/design-reference/ — extracted design tokens + screenshots of the live Bynder portal
```

## Status (2026-08-11)

- [x] Audit of live portal complete (see PLAN.md Part 1)
- [x] Design tokens extracted; official KPS wordmark in `apps/web/public/brand/`
- [x] **Local MVP RUNNING** — sign-in, faceted asset bank, search, lightbox,
      collections + public `/c/{token}` share links, upload, curated homepage
      (Projects / Templates / Brand Guidelines / People)
- [x] 49 test assets ingested (9 real from Bynder w/ faithful metadata, 40 synthetic)
- [x] **Bynder parity gaps 1–7 and 9 CLOSED** (see the table below)
- [ ] ⚠ No Bynder API on KPS plan (PLAN.md Part 4 revision) — migration = website
      bulk export later; `apps/migrate` exporter kept in case support enables API
- [ ] Azure deployment phase (replaces AWS): Bicep infra + Blob storage driver +
      queue swap; `sst.config.ts` is the AWS-shaped reference topology
- [ ] Deliberately still open — see "Known open items" below

### Bynder parity gaps 1–7 and 9 — closed

| # | Gap | What landed |
|---|---|---|
| 1 | Real previews for non-image formats | `apps/web/src/lib/previews/index.ts` — a dependency-free engine (mupdf WASM · yauzl · ag-psd · ffmpeg-static/ffprobe-static · sharp) covering PDF, AI, INDD, PSD, PPTX/DOCX/XLSX, video and audio. No Docker, no system binaries. Backfill: `node scripts/backfill-previews.mjs` |
| 2 | Related assets | `lib/assets/related.ts` (CLIP nearest-neighbours over `asset_embeddings`, then a metadata ladder: project → campaign → sub-type+location → same upload) rendered by `components/assets/RelatedAssets.tsx` in the lightbox |
| 3 | Crop / extend canvas | `components/assets/CropTool.tsx` (drag surface, aspect presets, brand-fill pad) → `POST /api/assets/{id}/crop`. Rect is validated against the dimensions **sharp reports for the stored file**, and one `download_events` row (variant `crop`) is written *before* any bytes exist |
| 4 | Collections sidebar / groups / sharing | Six-bucket sidebar with live counts, search-within + sort, collection **groups** (folders), and internal **"Share with people"** (`collection_members`, viewer/curator). Migration `0002_notifications_collection_sharing.sql` |
| 5 | Project sub-facets + terms of use | `sector` and `valueband` (the other two thirds of Bynder's Project Profile dropdown, via the `projects` join) and `terms` on the `/media` facet contract |
| 6 | Grid zoom | `?zoom=s\|m\|l\|xl` → `data-zoom` on the grid container; a view preference, so "Clear all" leaves it alone |
| 7 | (rolled into 4/5 — collections + facet UI) | |
| 9 | Notifications | Header bell + panel, `GET /api/notifications`, mark-read/mark-all-read. Write helpers in `lib/notifications/create.ts` are wired into a successful upload (`lib/upload/actions.ts`) and dropzone submission (`api/public/dropzone/route.ts`), both fire-and-forget inside try/catch so a bell failure can never fail an upload. Demo feed: `node scripts/seed-notifications.mjs [--reset]` |

### Known open items (deliberate)

- **News in nav** — skipped by Viktor. `news_posts` + `scripts/seed-news.mjs` exist;
  no nav entry and no CMS surface.
- **Video CLIP trimming** — the lightbox stylesheet carries the clip-tool design
  (`lightbox.module.css`), but there is **no** `POST /api/assets/{id}/clip` route and
  no server-side ffmpeg trim wiring, so the tool is not mounted. Video *previews*
  (poster + 720p `video_preview.mp4`) do work.
- **PPTX/DOCX slide rendering** — only Office's own embedded `docProps/thumbnail.*`
  is used. Files saved without one land at `derive_status='none'` by design:
  rendering a slide needs LibreOffice, which we deliberately do not ship.
- **Turnstile** — `POST /api/public/dropzone` is protected by a honeypot + per-IP
  rate limit only. The Cloudflare Turnstile verification is a marked `TODO(turnstile)`
  in that route and must be wired before the dropzone is public in production.
- **Terms-of-use facet has no data** — every seeded asset has `terms_of_use = NULL`,
  so the facet renders with a 0 count. It needs real values at migration time.
- **Azure deploy phase** — nothing is deployed; local-only.

## Run it locally (demo)

```bash
npm run db:up
```

```bash
npm run dev
```

Then open http://localhost:3000 (or use the `kps-dam-web` launch entry, port 3007).
Sign in with any email + role `admin` (dev auth). DB = PGlite (no Docker needed),
data in `./data/pgdata`; if connections start failing, restart `npm run db:up`.

⚠ PGlite serves **one** connection at a time. A CLI script and the dev server
compete for it, so every script here retries on `ECONNRESET` — never run two at
once, and never run `next build` while the dev server is up (a second Next
process corrupts the shared `.next`).

After a fresh `npm run db:migrate`, populate the derived surfaces:

```bash
node scripts/backfill-previews.mjs     # real thumbs for PDF/AI/INDD/PSD/PPTX/video
node scripts/seed-notifications.mjs    # a demo feed for the header bell
```

## Human dependencies (blocking)

| # | Item | Who |
|---|---|---|
| 1 | Bynder **permanent API token** (admin → Settings → Advanced → Portal settings → API tokens) | Robert Mitchell / Bynder admin |
| 2 | Bynder contract end date, notice period, annual cost | Finance / whoever signed |
| 3 | Exact storage GB + video minutes (admin usage report) | Bynder admin |
| 4 | AWS account (me-central-1 enabled) + IAM admin for IaC | Viktor / IT |
| 5 | Entra app registration + App Roles + admin consent | IT (M365 tenant admin) |
| 6 | DNS control of kpsworld.com (CNAME flip at cutover) | IT / domain registrar owner |
| 7 | Web licenses for **Albra** (display serif) + **Sofia Pro** (UI sans) | Marketing (check existing brand license bundle) |

## Run the Bynder exporter (when token exists)

```bash
# metadata only (fast, ~25k API calls, resumable):
BYNDER_BASE=https://brand.kpsworld.com BYNDER_TOKEN=xxx node apps/migrate/src/bynder-export.mjs --out ./export --skip-originals

# full run including original file downloads (0.3–1 TB — point --out at a big disk or run near S3):
BYNDER_BASE=https://brand.kpsworld.com BYNDER_TOKEN=xxx node apps/migrate/src/bynder-export.mjs --out D:/bynder-export
```

Everything is raw-first (JSONL exactly as the API returned it); transformation to our schema happens later and can always be re-run. The exporter is idempotent — re-running skips completed items.

## Design parity

Live-portal look & feel (see `docs/design-reference/design-tokens.md`):
navy `#212C40` on white · display serif **Albra** (hero 48px/400, card titles 24px/400) ·
UI sans **Sofia Pro** (body 14px, nav 16px) · 5px button radius · white cards, subtle borders.
Bynder serves thumbnails via expiry+signature URLs — our CloudFront signed-URL design mirrors this.
