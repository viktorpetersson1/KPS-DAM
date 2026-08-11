# Rebuild brand.kpsworld.com (Bynder DAM) In-House — Audit, Due Diligence & Plan

## Context

KPS + Mart's digital asset management platform (brand.kpsworld.com) runs on **Bynder**, a SaaS DAM whose mid-size contracts typically run **$30–75k/yr (median ~$41k)**. Viktor asked for a full review/audit/due diligence of the platform and a plan to rebuild it in-house — same structure and look & feel, improved where possible — hosted on a local server or AWS.

Audit performed 2026-08-10 by browsing the live portal (Viktor's logged-in account). Decisions confirmed with Viktor: **host on AWS**, **custom build** (not ResourceSpace/Pimcore), improvements in scope: **Entra ID SSO, AI tagging + smart search, usage analytics, Arabic/RTL**.

**Bottom line:** everything KPS actually uses is rebuildable at parity or better. Target run cost **≈$60–110/mo (~$1k/yr) vs ~$41k/yr** — a ~97% reduction — with ~12–14 weeks to DNS cutover (solo + AI-assisted). The honest trade: uptime/security/backups become our pager, and Bynder's SLA/support disappears.

---

## Part 1 — Audit of the current portal

### Scale & content

| Fact | Value |
|---|---|
| Total assets | **12,207** |
| By type | Photography 10,162 · Presentation 803 · Document 768 · Video 667 · Graphic 252 · Audio 17 |
| By format | JPEG 8,921 · PDF 742 · MP4 261 · PPT 189 · PNG 123 · MOV 70 · HEIC 38 · INDD 14 · AI 13 · PSD/DOCX/ZIP few |
| Original sizes | Photos ~8192×5464px ~14MB → est. **300GB–1TB** total (exact = due-diligence item #1) |
| Collections | **388** (385 published online with public share URLs — the client-facing product) |
| Activity | Uploads every year 2012→2026 (2025: 1,823) — actively used, growing |
| Users | Per-user accounts, no self-registration; Viktor = normal user; admin ≈ Robert Mitchell (marketing) |

### Information architecture (replicate 1:1)

**Nav:** Home · Assets (`/media/`) · Collections (`/collections/`) + global search + Upload media + notifications + user menu.

**Taxonomy (the faceted filter bar):**
- **Company**: KPS, Mart
- **Asset Type → Asset Sub-Type (20 values: Project Photography 6,306, Event Photography 2,351, KPS Event 1,409, Staff 761, Site Staff 411, Screens H/V, Corporate Logo, Letterhead, Font, Brand Color/Device/Guideline, Brochure, Corporate Video, Digital Artwork/Banner, Print Artwork, Sound Clip, Mart Event) → File Type** (cascading)
- **Project Profile**: Project Names (~150+ clients: Accenture, Adidas, BlackRock, Dubai Municipality…) · Client Sector (35) · Project Value US$ (5 bands)
- **Campaign** (~30 events) · **Terms of Use** ("Seek permission") · **Location** (KPS offices: Dubai 4,147, Abu Dhabi 811, Cairo, Jeddah, Khobar, London, Beirut) · **Year** (2012–2026)
- Free **Tags** · **Color** filter · **Saved filters** per user

### Feature inventory (what must exist at parity)

- **Asset bank:** faceted grid/list with live counts · search (Title/Description scope) · sort/zoom · batch select → add-to-collection / share / download · lightbox with metadata, deep link (`?mediaId=`) · auto-derivatives (Original + large + small) · link-to-file (permanent public CDN URL) · embed code · in-browser Crop/Extend canvas · **download-reason prompt** (audit trail) · drag-drop upload
- **Collections:** owned, publish-online toggle → public URLs (`/share/{GUID}`, `/web/{hash}/{slug}`) · 385 live public links · groups
- **Portal CMS:** branded homepage (hero carousel + search + ~18 curated collection cards per brand + news teaser) · News articles · **"Share your files"** public upload dropzone
- **Brand guidelines:** just published collections containing a designed PDF — no special CMS needed
- **Auth:** Bynder-native passwords + CAPTCHA; 16 UI languages; roles (user/admin, upload rights)
- **Not in use (don't build):** Bynder Studio/templating, workflow approvals, integrations marketplace

### Look & feel (clone from screenshots captured in audit)

White ground · navy ~#1B2A4A · serif display headings · sans body · white cards, subtle borders · KPS diamond logo · pill buttons. Phase 0 archives full-page screenshots + computed CSS (incl. exact display font + license check) while portal access exists; Playwright visual comparison drives parity.

---

## Part 2 — What's possible vs not (due-diligence verdict)

**Parity or better:** library/facets/search, derivatives, collections + public shares (same URL semantics + 301s from old links), homepage/news CMS, dropzone, crop, download-reason audit → all straightforward. **Better than Bynder:** Entra ID SSO w/ MFA (vs passwords+CAPTCHA), typo-tolerant + semantic search, AI auto-tagging, real analytics, UAE data residency (PDPL — staff photos are personal data).

**Hard / accepted gaps:** INDD previews (no OSS renderer — extract embedded preview via exiftool, else placeholder; 14 files) · 16-language UI (ship EN + AR per Viktor; the rest almost certainly unused — verify in Bynder analytics) · vendor SLA/support — **Viktor becomes the SLA**; mitigated by boring architecture, IaC, runbooks, monitoring, trained second admin.

**Not possible:** keeping Bynder-hosted CDN URLs alive after contract end — any hard-coded `*.getbynder.com` links in email signatures / kpsworld.com embeds die regardless; must inventory and re-point during parallel run.

---

## Part 3 — Architecture

> **⚠ REVISED 2026-08-10 (Viktor): hosting moves to AZURE** (KPS has an Azure tenant; M365/Entra
> shop; region **UAE North, Dubai**). The AWS design below stays as the reference architecture —
> every component maps 1:1 and the app code is already cloud-agnostic where it matters:
>
> | AWS (below) | Azure (actual) | Notes |
> |---|---|---|
> | S3 buckets | **Blob Storage** containers (originals/derivatives/uploads) | storage driver interface in @kps-dam/core — add AzureBlobDriver; SAS tokens replace presigned URLs |
> | CloudFront + signed URLs | **Front Door Std** (or Azure CDN) + short-lived **SAS** for gated media | /f/ public links stay app-routed |
> | Lambda (OpenNext) | **App Service** (Linux container) — `output: "standalone"` runs as-is | Container Apps = alternative w/ scale-to-zero |
> | RDS Postgres 16 | **Azure Database for PostgreSQL Flexible Server** (B1ms+) | pgvector supported → AI search unchanged |
> | SQS + Fargate worker | **Storage Queue + Container Apps Job** (KEDA scale-0) | same worker Docker image |
> | SES | Azure Communication Services email (or Resend) | |
> | SST v3 (sst.config.ts) | **Bicep** templates in infra/ | sst.config.ts kept as reference of the topology |
> | WAF + Turnstile | Front Door WAF policy + Turnstile | |
> | on-prem rclone mirror | **azcopy sync** to \\Dxb-kps-dfs | same third-copy strategy |
>
> Entra ID SSO becomes first-party (same tenant). Est. run cost same ballpark: ~$60–120/mo
> (App Service B1/P0v3 + Flexible Server burstable + Blob ~120GB + optional Front Door).
> Needed from IT: subscription/resource group + contributor access, Entra app registration
> (unchanged brief in docs/requests.md).

```
brand.kpsworld.com → CloudFront (ACM us-east-1, WAF) 
  ├─ /_next/static/* → S3 site assets (public, immutable)
  ├─ /f/*  → S3 derivatives, OAC, unsigned unguessable publicId paths (link-to-file parity)
  ├─ /d/*  → S3 originals+derivatives, OAC + signed URLs (trusted key group)
  └─ default → Next.js 15 on Lambda (OpenNext/SST v3)
        ├─ RDS Postgres 16 (db.t4g.micro, private subnet)
        ├─ SQS media-jobs → Fargate worker (scale 0→N on queue depth)
        ├─ S3: kps-dam-originals / -derivatives / -uploads (quarantine) / -site
        └─ SES notifications
```

- **IaC:** everything in `sst.config.ts` — one `npx sst deploy`. No NAT gateway (worker in public subnet w/ egress-only SG; S3 via free gateway endpoint). Escape hatch: app builds `output:"standalone"` so moving Lambda→Fargate is a day if needed.
- **Stack:** Next.js 15 App Router + TS + Tailwind/shadcn + Drizzle + Zod + Uppy (multipart direct-to-S3) + nuqs (filter state in URL = shareable filtered links, Bynder-style) + next-intl (EN + AR/RTL).
- **Search: Postgres-only** — tsvector (weighted title/tags/description/filename) + pg_trgm for typos; facet counts = `GROUP BY`/`FILTER` on 12k rows (instant, transactionally consistent). `SearchProvider` interface reserved so Meilisearch can slot in later if relevance complaints appear. OpenSearch rejected (~$26/mo JVM babysitting for 12k docs).
- **Auth:** Auth.js v5 `microsoft-entra-id` provider, JWT sessions, tenant-locked; roles via **Entra App Roles** (admin/contributor/viewer) on security groups. Public routes bypass by middleware matcher: `/c/*` (shares), `/f/*`, `/share-files`, legacy redirects. Break-glass local admin credential (vaulted).
- **Delivery security:** CloudFront **signed URLs** for all gated media (6h share-page TTL, 15min originals) — originals ride CloudFront's always-free 1TB/mo egress; S3 presigned only for uploads; `/f/{publicId}/{variant}` = permanent revocable-by-rotation public links.
- **Derivative pipeline (the hard part):** one Docker worker image — libvips **built with libheif** (sharp `--build-from-source`; npm prebuilt excludes HEIC), ImageMagick (PSD), Ghostscript (AI), poppler (PDF), LibreOffice headless (PPT/DOC→PDF), ffmpeg (poster + 720p H.264 preview, CloudFront range requests, **no HLS**), exiftool. Renditions: thumb 480 WebP / preview 1200 WebP / large 2048 JPEG (superset of Bynder's 640/1024). CMYK→sRGB via ICC transform (Print Artwork assets!). Computes pHash (dedupe) + dominant colors (color filter parity). MediaConvert = fallback for exotic codecs only.
- **Uploads/dropzone:** public `/share-files` — Uppy → quarantine bucket, Cloudflare Turnstile + WAF rate rules, GuardDuty S3 malware scan, then admin **Inbox** moderation (status='inbox') before entering the bank.

### DB schema (Drizzle; first-class columns, NOT Bynder's generic EAV — taxonomy is known & stable; `custom jsonb` escape hatch)

`users` (entra_oid, role) · `assets` (bynder_id, public_id nanoid, company, asset_type, subtype_id, title, description, project_id, campaign_id, location_id, year, terms_of_use, status active|inbox|archived, original_key, mime, bytes, w/h, duration, pages, phash, dominant_colors, exif, search_tsv, custom) · `asset_renditions` · `projects` (+client_sector, value_band, code → future KPS project-system tie-in) · `campaigns` · `locations` · `tags`/`asset_tags` · `collections` (bynder_id, owner, is_published) · `collection_assets` · `shares` (token 128-bit → `/c/{token}`, allow_download/original, password/expiry = improvement, revoked_at, view_count) · `legacy_links` (old_path → share, hits) · `download_events` (reason_text + category — audit parity+) · `events` (analytics) · `news_posts` · `homepage_cards` · `saved_filters` · `upload_batches` · `bynder_map` (migration idempotency) · Phase 4: `asset_embeddings` (pgvector).

### On-prem verdict (asked & answered)

Not advisable as primary: 385 client-facing links gated by office uplink/power/one VM; orphan Linux pet in a Windows shop; TCO worse than $100/mo AWS. **Local server's right role = third backup copy:** nightly `rclone sync` of originals to `\\Dxb-kps-dfs\...\dam-mirror` (ransomware-independent local copy on kit KPS owns).

---

## Part 4 — Migration plan (Bynder → new portal)

> **⚠ REVISED 2026-08-10 (Viktor):** KPS's Bynder plan has **no API access** — the only export
> path is bulk download through the website UI. Strategy changed to: **build the platform
> locally first with test assets**; once proven, do the full export via the website
> (select-all → batch download originals + "Export to CSV" for metadata, done in slices per
> Asset Type/Year facet to keep batches manageable; collections + share-link inventory captured
> by an authenticated crawl). The API exporter in `apps/migrate/` is kept in case API access
> can be enabled at migration time (worth one Bynder-support ask before the manual slog — but
> do not count on it). AWS deployment also deferred until the local build is proven.

Bynder API v4 with permanent admin token. Rate limit 4,500 req/5min (~15 rps) → ~25k requests ≈ hours; the 0.3–1TB originals download is the long pole (run exporter in me-central-1, stream multipart to S3).

**Step 0 — run THIS WEEK regardless of build (insurance against contract/API surprises):**
1. `GET /api/v4/metaproperties?options=1` → archive taxonomy tree (IDs/labels/hierarchy) as JSONL to S3
2. `GET /api/v4/media?limit=1000&page=N&versions=1` → all 12,207 **raw JSON** archived (transform later, never lose fields)
3. Per asset `GET /api/v4/media/{id}/download` → stream original to `kps-dam-originals/bynder/{id}/`; verify content-length; record in `bynder_map` (resumable)
4. `GET /api/v4/collections` (all 388 incl. publish state) + `/collections/{id}/media` membership + `/api/v4/tags`
5. Crawl the 385 published collections → record every `/share/{GUID}` + `/web/{hash}/{slug}` → seeds `legacy_links`
6. Screenshot/DOM/CSS archive of every page type (design parity reference)

**ETL gotchas:** metaproperty values arrive as option **IDs or labels depending on payload shape** — map via archived taxonomy IDs, hard-fail on unmapped values (no silent drops). Sub-Type hierarchy comes from the metaproperty tree, not string parsing. **Regenerate all derivatives with our pipeline** (never scrape Bynder's thumb URLs). Map collection owners Bynder-user→Entra by email; pre-provision `users`. Saved filters aren't exportable (small, accepted loss — users recreate).

**Reconciliation gate (blocks cutover):** automated report must match audit numbers — Photography 10,162 · Project Photography 6,306 · Dubai 4,147 · JPEG 8,921 · 2025=1,823 · 385 published collections.

**Cutover:** 2–4 week parallel run · delta sync via `media?dateModified=` (short upload freeze at flip) · CNAME TTL→300s a week early · flip DNS → `legacy_links` 301s take over (monitor hits/404s) · re-point hard-coded `*.getbynder.com` URLs found in signatures/website · keep Bynder read-only 30–60 days, final archive verify, decommission.

---

## Part 5 — Phased delivery (solo + AI pair, ~50–70% time)

| Phase | Weeks | Scope |
|---|---|---|
| **0 Insurance & foundations** | 1–2 | Admin API token · full raw export + originals to S3 (Step 0) · screenshot/CSS archive · Entra app registration (IT favor: redirect URI + admin consent) · SST bootstrap (buckets/RDS/SQS/CloudFront/WAF) · Drizzle schema · due-diligence checklist answered |
| **1 MVP (internal alpha)** | 3–6 | Entra sign-in + roles · image/PDF pipeline · ETL to Postgres · faceted grid + search + sort + views · lightbox (metadata, renditions, signed downloads + reason dialog) · collections CRUD + `/c/{token}` public pages · batch actions. **Alpha to marketing wk 6 with real data** |
| **2 Parity** | 7–10 | Video/office/PSD/AI/audio pipeline · homepage CMS + news + cards · dropzone + Turnstile + GuardDuty + Inbox · saved filters · `/f/` links + embed · crop tool · legacy 301 routes · analytics dashboards · admin (users/taxonomy/shares) · i18n scaffold (EN live) |
| **3 Cutover** | 11–13 | Reconciliation gate green · marketing UAT · parallel run + delta sync · DNS flip · hypercare · runbooks + second-admin handover |
| **4 Improvements** (confirmed by Viktor; **Arabic DROPPED 2026-08-10 — English only**) | pulled forward to local build | **AI**: pgvector + CLIP embeddings (local, no API cost) → natural-language search; Claude batch auto-tag/caption (ANTHROPIC_API_KEY-gated) · **Analytics**: /admin/analytics dashboard, share-link opens, top assets · Most-downloaded homepage rail · per-project galleries keyed on `projects.code` · Teams OG-unfurls · share expiry/password defaults |

---

## Part 6 — Running cost (me-central-1, ~0.75TB, ~50 users)

| Item | $/mo |
|---|---|
| S3 originals (Intelligent-Tiering) + derivatives + quarantine | 11–16 |
| S3 CRR DR copy (eu-central-1) | 9–11 |
| CloudFront (<1TB/mo = always-free tier) | 0–2 |
| Lambda app (OpenNext) | 1–5 |
| RDS db.t4g.micro + PITR | 14–19 |
| Fargate worker (scale-to-zero) + SQS | 3–9 |
| WAF + GuardDuty scan + Route53/ACM/SSM/CloudTrail/CW/SES | 15–25 |
| **Total** | **≈$55–90 (≤$110 w/ headroom) ≈ $1k/yr vs Bynder ~$41k/yr** |

One-time: derivative regen + video transcode ≈ $20–60 Fargate; Sentry/Checkly/Turnstile free tiers. Real ongoing cost = Viktor-hours (~0.5–1 day/month steady state).

**Security non-negotiables:** WAF managed+rate rules on `/c/* /f/*` dropzone auth · Turnstile · S3 Block Public Access + OAC-only · signed URLs default · GuardDuty on uploads · SSM secrets · CloudTrail · Entra MFA/CA · Renovate patching · admin audit log · backups = RDS PITR + weekly dump + originals versioning + CRR + on-prem rclone mirror + **quarterly restore drill**.

---

## Part 7 — Due-diligence checklist (answer in Phase 0, before serving Bynder notice)

1. **Bynder contract end date + notice period** (whole schedule pivots on this; serve notice only after raw export is safe in S3) + actual annual cost (business case)
2. **API token** availability on current plan (needs Robert Mitchell / Bynder admin)
3. Exact storage GB + video minutes (admin usage report)
4. User count + monthly-active reality
5. Which collections/links actually circulate externally + hard-coded Bynder CDN URLs in signatures/website
6. DNS control of kpsworld.com (who flips the CNAME)
7. Entra tenant admin cooperation (app registration + App Roles)
8. Display font web license
9. Bynder analytics check on assumed-dead features (languages used, crop usage, mobile/Adobe plugins)
10. PDPL/consent posture for staff photography (supports me-central-1 choice)

---

## Verification

- **Phase 0:** exporter re-runnable with zero new rows (idempotent); S3 object count + total bytes vs Bynder-reported; spot-open 20 random originals.
- **Build:** Playwright e2e per feature (search, facet counts, share page anonymous access, download-reason logging, dropzone→Inbox flow); Playwright visual diffs vs archived Bynder screenshots for look & feel parity; pipeline golden tests (one fixture per format incl. HEIC, CMYK JPEG, PSD, AI, PPTX, MOV).
- **Pre-cutover:** reconciliation report green (counts above) · all 385 legacy URLs 301-tested by script · anonymous crawler confirms no gated route leaks without session · WAF/ratelimit smoke test · restore drill from backup.
- **Post-cutover:** monitor `legacy_links.hits`, 404s, Sentry, uptime probe; Bynder read-only fallback for 30–60 days.
