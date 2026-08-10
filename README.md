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

## Status (2026-08-10)

- [x] Audit of live portal complete (see PLAN.md Part 1)
- [x] Design tokens extracted; official KPS wordmark in `apps/web/public/brand/`
- [x] **Local MVP RUNNING** — sign-in, faceted asset bank, search, lightbox,
      collections + public `/c/{token}` share links, upload, curated homepage
      (Projects / Templates / Brand Guidelines / People)
- [x] 49 test assets ingested (9 real from Bynder w/ faithful metadata, 40 synthetic)
- [ ] ⚠ No Bynder API on KPS plan (PLAN.md Part 4 revision) — migration = website
      bulk export later; `apps/migrate` exporter kept in case support enables API
- [ ] AWS phase (deferred until local build proven): account, `npx sst deploy`,
      worker Docker image validation (no local Docker — engine broken)
- [ ] Phase 2 parity leftovers: grid batch add-to-collection, dropzone page, news CMS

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
