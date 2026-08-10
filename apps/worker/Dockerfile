# syntax=docker/dockerfile:1

# =============================================================================
# kps-dam media worker — derivative pipeline image (PLAN.md Part 3, "the hard part")
#
# One image carries the full media toolchain: libvips (with libheif), ImageMagick,
# Ghostscript, poppler, LibreOffice headless, ffmpeg, exiftool. Runs on Fargate,
# scaling 0→N on SQS queue depth (topology in sst.config.ts).
#
# Build context is the REPO ROOT — the workspace install needs the root lockfile:
#
#   docker build -f apps/worker/Dockerfile -t kps-dam-worker .
#
# =============================================================================

# node:20-bookworm = Node 20 LTS on Debian 12 "bookworm". Deliberately the FULL
# image, not -slim: it ships the compiler toolchain the from-source sharp build
# needs (build-essential, python3, pkg-config).
FROM node:20-bookworm

# -----------------------------------------------------------------------------
# System media toolchain — single layer, no recommends, apt lists cleaned.
#
#   libvips-dev    sharp is compiled against this SYSTEM libvips instead of using
#                  the npm prebuilt binary. Why: the prebuilt deliberately excludes
#                  HEIC/HEIF decode (HEVC patent licensing) and the portal holds
#                  38 HEIC originals (PLAN.md Part 1).
#                  CLAIM VERIFICATION — "bookworm's libvips links libheif":
#                  Debian bookworm ships libvips 8.14.x built with HEIF support;
#                  `apt-cache depends libvips42 | grep heif` lists libheif1, and
#                  `vips --vips-config | grep -i heif` (from libvips-tools)
#                  reports "heif: true". Rather than trusting that comment to
#                  stay true across base-image bumps, the smoke-test RUN step
#                  below HARD-FAILS the build if sharp comes out without HEIF.
#
#   build-essential python3 pkg-config
#                  Required by node-gyp for the sharp source build. Already
#                  present in node:20-bookworm — pinned explicitly so a future
#                  switch to -slim cannot silently break the build.
#
#   imagemagick    PSD: flatten first layer `[0]` to PNG. NOTE: bookworm ships
#                  ImageMagick 6, so the CLI is `convert`, not IM7's `magick`
#                  (pipeline.ts accounts for this via IMAGEMAGICK_BIN).
#
#   ghostscript    AI: .ai files (Illustrator ≥9) are PDF-compatible; gs
#                  rasterises page 1.
#
#   poppler-utils  PDF: pdftoppm (page-1 raster) + pdfinfo (page count).
#
#   libreoffice-{writer,impress,calc,draw}
#                  Office → PDF via `soffice --headless`. Debian has no separate
#                  "headless" package; installing the document components with
#                  --no-install-recommends is the minimal headless-capable set
#                  (no Java, no desktop integration). The fonts-* packages keep
#                  converted PPT/DOCX from rendering as tofu.
#
#   ffmpeg         Video poster + 720p H.264 preview; audio waveform + MP3.
#
#   exiftool       EXIF/XMP extraction, incl. best-effort INDD embedded-preview
#                  (PageImage) extraction.
RUN apt-get update && apt-get install -y --no-install-recommends \
      libvips-dev \
      build-essential python3 pkg-config \
      imagemagick \
      ghostscript \
      poppler-utils \
      libreoffice-writer libreoffice-impress libreoffice-calc libreoffice-draw \
      fonts-liberation fonts-dejavu-core fonts-noto-core \
      ffmpeg \
      exiftool \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# -----------------------------------------------------------------------------
# Dependency install — sharp compiled from source against the system libvips.
#
#   SHARP_FORCE_GLOBAL_LIBVIPS=1     never fall back to a vendored libvips;
#                                    link the Debian one (the one with libheif)
#   npm_config_build_from_source=true  skip the npm prebuilt binaries entirely
ENV SHARP_FORCE_GLOBAL_LIBVIPS=1 \
    npm_config_build_from_source=true

# Manifests first so Docker layer caching survives source-only changes.
# ALL workspace manifests must be present: `npm ci` validates the lockfile
# against every workspace declared in the root package.json and fails on a
# partial tree (apps/web and apps/migrate are never built here, but their
# manifests are required for the install to run at all).
# sharp's from-source build additionally requires node-addon-api + node-gyp,
# declared in apps/worker/package.json devDependencies (sharp >= 0.33).
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/
COPY apps/migrate/package.json apps/migrate/
RUN npm ci

# Smoke test: fail the IMAGE BUILD if sharp cannot decode HEIF. This proves both
# the "bookworm libvips links libheif" claim above and that the source build
# actually ran (the prebuilt would pass every other check but fail this one).
RUN node <<'EOF'
const sharp = require('sharp');
const heif = sharp.format.heif;
if (!heif || !heif.input || !heif.input.file) {
  console.error('FATAL: sharp built without HEIF input — system libvips is missing libheif');
  process.exit(1);
}
console.log(`sharp ${sharp.versions.sharp} / libvips ${sharp.versions.vips} — HEIF decode OK`);
EOF

# -----------------------------------------------------------------------------
# Build TypeScript → dist/ (workspace dependency first; each workspace defines
# a `build` script emitting to its own dist/). Dev deps are pruned afterwards —
# sharp is a production dep, so its compiled binding survives the prune.
COPY packages/core packages/core
COPY apps/worker apps/worker
RUN npm run build --workspace @kps-dam/core \
 && npm run build --workspace @kps-dam/worker \
 && npm prune --omit=dev

# -----------------------------------------------------------------------------
# Runtime hardening: non-root. /app stays root-owned (read-only to the worker);
# all scratch IO goes to TMPDIR (per-job dirs created/removed by index.ts).
# LibreOffice gets a per-job profile via -env:UserInstallation (pipeline.ts),
# so no writable-$HOME tricks are needed — the user still gets a real home for
# tool caches (fontconfig etc.).
RUN useradd --system --create-home --shell /usr/sbin/nologin worker
USER worker
ENV NODE_ENV=production \
    TMPDIR=/tmp

WORKDIR /app/apps/worker

# Configuration is injected by the Fargate task definition (see sst.config.ts):
#   AWS_REGION          me-central-1
#   MEDIA_QUEUE_URL     SQS media-jobs queue
#   ORIGINALS_BUCKET    kps-dam-originals
#   DERIVATIVES_BUCKET  kps-dam-derivatives
#   DATABASE_URL        RDS Postgres (Phase 1)
ENTRYPOINT ["node", "dist/index.js"]
