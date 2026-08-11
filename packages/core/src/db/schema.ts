/**
 * KPS DAM — canonical database schema (Drizzle ORM / drizzle-orm/pg-core, PostgreSQL 16).
 *
 * This file is the contract shared by the web app (apps/web), the derivative
 * worker (apps/worker) and the Bynder ETL (apps/migrate). It implements
 * docs/PLAN.md Part 3 "DB schema": first-class columns for the known, stable
 * taxonomy — deliberately NOT Bynder's generic EAV — with a `custom` jsonb
 * escape hatch on `assets` for anything genuinely ad-hoc.
 *
 * Conventions
 * - Explicit snake_case column names everywhere (no runtime casing mapper).
 * - uuid PKs via gen_random_uuid() (built into PG 13+).
 * - timestamptz for every timestamp.
 * - Assets are archived (status = 'archived'), never hard-deleted, so audit
 *   rows (download_events) use ON DELETE RESTRICT rather than CASCADE.
 *
 * Required extensions (create in migration 0000, before any table):
 *   CREATE EXTENSION IF NOT EXISTS pg_trgm;   -- typo-tolerant search (PLAN Part 3)
 *   -- Phase 4 only: CREATE EXTENSION IF NOT EXISTS vector;  -- pgvector
 */

import { sql, type SQL } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  customType,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  real,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
  vector,
} from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";

/* -------------------------------------------------------------------------- */
/*  Custom column types                                                       */
/* -------------------------------------------------------------------------- */

/**
 * Postgres `tsvector`. Drizzle has no built-in tsvector type; the stored
 * value is only ever read/written by Postgres itself (generated column +
 * GIN index + `@@` queries), so the TS-side data type is an opaque string.
 */
const tsvector = customType<{ data: string }>({
  dataType() {
    return "tsvector";
  },
});

/* -------------------------------------------------------------------------- */
/*  Enums (fixed, audit-verified vocabularies — see PLAN.md Part 1)           */
/* -------------------------------------------------------------------------- */

/** Roles come from Entra App Roles on security groups (PLAN Part 3, Auth). */
export const userRoleEnum = pgEnum("user_role", ["admin", "contributor", "viewer"]);

/** Brand facet: KPS or Mart (audit: Company filter, 2 values). */
export const companyEnum = pgEnum("company", ["kps", "mart"]);

/**
 * Top-level asset type facet. Audit counts: Photography 10,162 · Presentation
 * 803 · Document 768 · Video 667 · Graphic 252 · Audio 17. The 20 sub-types
 * live in `asset_subtypes` (admin-manageable rows, not an enum — Phase 2
 * ships a taxonomy admin).
 */
export const assetTypeEnum = pgEnum("asset_type", [
  "photography",
  "presentation",
  "document",
  "video",
  "graphic",
  "audio",
]);

/**
 * Terms-of-use facet. Only "Seek permission" was observed in the audit;
 * "unrestricted" is the complement for assets carrying no restriction.
 * Column is nullable on `assets` (most assets have no terms set).
 */
export const termsOfUseEnum = pgEnum("terms_of_use", ["unrestricted", "seek_permission"]);

/**
 * Asset lifecycle (PLAN Part 3):
 *   inbox    — arrived via the public "/share-files" dropzone, awaiting
 *              admin Inbox moderation; invisible to the asset bank.
 *   active   — live in the bank.
 *   archived — hidden from the bank but retained (we never hard-delete).
 */
export const assetStatusEnum = pgEnum("asset_status", ["inbox", "active", "archived"]);

/**
 * Derivative-pipeline state per asset (worker writes this; admin UI reads it).
 *   pending    — enqueued, no worker has picked it up yet (ETL default).
 *   processing — a worker holds the SQS message now.
 *   done       — every applicable rendition uploaded.
 *   failed     — pipeline errored after retries; see derive_error.
 *   none       — no preview is possible for this format (e.g. INDD with no
 *                embedded PageImage, ZIP) — distinct from "failed" by design.
 */
export const deriveStatusEnum = pgEnum("derive_status", [
  "pending",
  "processing",
  "done",
  "failed",
  "none",
]);

/**
 * Derivative renditions produced by the worker pipeline (PLAN Part 3):
 *   thumb         — 480px WebP (grid)
 *   preview       — 1200px WebP (lightbox)
 *   large         — 2048px JPEG (superset of Bynder's 640/1024 derivatives)
 *   pdf_preview   — full converted PDF (office documents; lightbox embed)
 *   poster        — still frame for video/audio artwork
 *   video_preview — 720p H.264 MP4 (CloudFront range requests, no HLS)
 *   waveform      — audio waveform PNG (brand navy on transparent)
 *   audio_preview — MP3 preview
 * MUST stay a superset of `RenditionKind` in apps/worker/src/pipeline.ts minus
 * `placeholder` (a marker only — never uploaded; s3_key here is NOT NULL, so a
 * placeholder row cannot exist). New kinds are added by enum migration.
 */
export const renditionKindEnum = pgEnum("rendition_kind", [
  "thumb",
  "preview",
  "large",
  "pdf_preview",
  "poster",
  "video_preview",
  "waveform",
  "audio_preview",
]);

/**
 * What a public share token points at: a whole collection (the 385 published
 * Bynder collections migrate as these) or a single asset. Ad-hoc "share this
 * selection" from batch actions is modelled as an unlisted collection.
 */
export const shareKindEnum = pgEnum("share_kind", ["collection", "asset"]);

/* -------------------------------------------------------------------------- */
/*  Open vocabularies (text columns, deliberately NOT pgEnum)                  */
/* -------------------------------------------------------------------------- */

/**
 * Notification kinds. A `text` column with a TS union rather than a pgEnum:
 * new kinds are a code change, not a migration + enum ALTER (which PGlite and
 * a live RDS both dislike mid-transaction). Rendering (icon/label) lives in
 * the web app; the DB stores the raw key.
 *
 *   upload_complete   — your upload batch finished deriving
 *   inbox_item        — a dropzone submission is awaiting moderation (admins)
 *   share_opened      — someone opened a share link you created
 *   collection_shared — a collection was shared with you (collection_members)
 *   system            — housekeeping/announcement (often a broadcast row)
 */
export const NOTIFICATION_KINDS = [
  "upload_complete",
  "inbox_item",
  "share_opened",
  "collection_shared",
  "system",
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

/** Membership role on a shared collection: read-only vs. may curate assets. */
export const COLLECTION_MEMBER_ROLES = ["viewer", "editor"] as const;
export type CollectionMemberRole = (typeof COLLECTION_MEMBER_ROLES)[number];

/* -------------------------------------------------------------------------- */
/*  Users                                                                     */
/* -------------------------------------------------------------------------- */

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /**
     * Entra ID object id (oid claim). Nullable: the vaulted break-glass local
     * admin and pre-provisioned ETL-mapped owners may exist before first SSO
     * sign-in populates it.
     */
    entraOid: text("entra_oid").unique(),
    email: text("email").notNull().unique(),
    displayName: text("display_name").notNull(),
    role: userRoleEnum("role").notNull().default("viewer"),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
  },
);

/* -------------------------------------------------------------------------- */
/*  Taxonomy lookup tables (facet vocabularies)                               */
/* -------------------------------------------------------------------------- */

/**
 * Asset Type → Asset Sub-Type cascade (20 audited values, e.g. Project
 * Photography 6,306 · Event Photography 2,351 · Corporate Logo …). Rows, not
 * an enum, because the Phase 2 admin manages this vocabulary. The Bynder
 * metaproperty-option id ↔ row mapping used by the ETL lives in `bynder_map`.
 */
export const assetSubtypes = pgTable(
  "asset_subtypes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Parent type — drives the cascading Type → Sub-Type filter UI. */
    assetType: assetTypeEnum("asset_type").notNull(),
    label: text("label").notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("asset_subtypes_type_label_uq").on(t.assetType, t.label)],
);

/**
 * Project Profile facet (~150+ client projects: Accenture, Adidas, BlackRock…).
 * `code` is reserved for the future tie-in with the KPS project system and the
 * Phase 4 per-project galleries (PLAN Part 5).
 */
export const projects = pgTable("projects", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull().unique(),
  /** Client Sector facet (35 audited values) — free vocabulary, admin-edited. */
  clientSector: text("client_sector"),
  /** Project Value US$ facet (5 audited bands, e.g. "$10M–$50M"). */
  valueBand: text("value_band"),
  /** KPS project-system code (future integration key). */
  code: text("code").unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Campaign facet (~30 events). */
export const campaigns = pgTable("campaigns", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Location facet — KPS offices (Dubai 4,147 · Abu Dhabi 811 · Cairo · …). */
export const locations = pgTable("locations", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Free tags. Application lower-cases/trims before insert to avoid dupes. */
export const tags = pgTable("tags", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/* -------------------------------------------------------------------------- */
/*  Upload batches (portal uploads + public dropzone submissions)             */
/* -------------------------------------------------------------------------- */

export const uploadBatches = pgTable("upload_batches", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** 'portal' (authenticated upload) or 'dropzone' (public /share-files). */
  source: text("source").notNull().default("portal"),
  /** Null for anonymous dropzone submissions. */
  uploaderId: uuid("uploader_id").references(() => users.id, { onDelete: "set null" }),
  /** Dropzone submitter details (the "Share your files" form fields). */
  guestName: text("guest_name"),
  guestEmail: text("guest_email"),
  note: text("note"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/* -------------------------------------------------------------------------- */
/*  Assets — the core table (12,207 rows at migration)                        */
/* -------------------------------------------------------------------------- */

export const assets = pgTable(
  "assets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Bynder media id — migration provenance; null for post-cutover uploads. */
    bynderId: text("bynder_id").unique(),
    /**
     * Unguessable nanoid used in permanent public link-to-file URLs
     * (`/f/{publicId}/{variant}` — PLAN Part 3, delivery security).
     */
    publicId: text("public_id").notNull().unique(),

    /* ---- faceted taxonomy (every column here is a filter in the UI) ---- */
    company: companyEnum("company").notNull(),
    assetType: assetTypeEnum("asset_type").notNull(),
    subtypeId: uuid("subtype_id").references(() => assetSubtypes.id, {
      onDelete: "restrict",
    }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    campaignId: uuid("campaign_id").references(() => campaigns.id, { onDelete: "set null" }),
    locationId: uuid("location_id").references(() => locations.id, { onDelete: "set null" }),
    /** Year facet (2012–2026 in the audit). */
    year: smallint("year"),
    termsOfUse: termsOfUseEnum("terms_of_use"),
    status: assetStatusEnum("status").notNull().default("active"),

    /* ---- descriptive metadata ---- */
    title: text("title").notNull(),
    description: text("description"),
    /** Original upload filename — searchable (weight D) and shown in the grid. */
    originalFilename: text("original_filename").notNull(),

    /* ---- storage & media facts (populated by the worker pipeline) ---- */
    /** S3 key of the original in kps-dam-originals. */
    originalKey: text("original_key").notNull(),
    mime: text("mime").notNull(),
    bytes: bigint("bytes", { mode: "number" }).notNull(),
    width: integer("width"),
    height: integer("height"),
    /** Video/audio duration. */
    durationSeconds: real("duration_seconds"),
    /** Page count for documents/presentations. */
    pages: integer("pages"),
    /** 64-bit perceptual hash, hex-encoded — Phase 4 dedupe report. */
    phash: varchar("phash", { length: 16 }),
    /** Dominant colours as hex strings — powers the colour filter. */
    dominantColors: jsonb("dominant_colors").$type<string[]>(),
    /** Selected EXIF/technical metadata extracted by exiftool. */
    exif: jsonb("exif").$type<Record<string, unknown>>(),

    /* ---- versioning ---- */
    /**
     * Version number of the original currently live on this row. The columns
     * above (original_key/original_filename/mime/bytes/width/height) always
     * mirror THIS version — `assets` stays the single read path for the app,
     * and `asset_versions` is the history beside it (one row per version,
     * including the current one). Starts at 1; "replace file" inserts
     * version N+1 and bumps this in the same transaction.
     */
    currentVersionNo: integer("current_version_no").notNull().default(1),

    /* ---- derivative pipeline state (worker-owned) ---- */
    deriveStatus: deriveStatusEnum("derive_status").notNull().default("pending"),
    /** Last pipeline error message; cleared on success. */
    deriveError: text("derive_error"),

    /* ---- escape hatch (PLAN: "custom jsonb") ---- */
    custom: jsonb("custom").$type<Record<string, unknown>>(),

    /* ---- full-text search ---- */
    /**
     * Denormalised weight-B text: tag labels + project name, space-joined.
     * A generated column cannot reference other tables, so application code
     * (and the ETL) rewrites this string whenever the asset's tags or project
     * change. Sole purpose is feeding `search_tsv` below.
     */
    searchMeta: text("search_meta"),
    /**
     * Weighted full-text vector (PLAN Part 3 "Search: Postgres-only").
     * Weighting:  A = title · B = tags/project (via search_meta) ·
     *             C = description · D = filename.
     * Filename uses the 'simple' config — stemming filenames is useless.
     * Query side pairs this with pg_trgm on title for typo tolerance.
     */
    searchTsv: tsvector("search_tsv").generatedAlwaysAs(
      (): SQL =>
        sql`setweight(to_tsvector('english', coalesce(${assets.title}, '')), 'A') || setweight(to_tsvector('english', coalesce(${assets.searchMeta}, '')), 'B') || setweight(to_tsvector('english', coalesce(${assets.description}, '')), 'C') || setweight(to_tsvector('simple', coalesce(${assets.originalFilename}, '')), 'D')`,
    ),

    /* ---- provenance ---- */
    uploadBatchId: uuid("upload_batch_id").references(() => uploadBatches.id, {
      onDelete: "set null",
    }),
    uploadedBy: uuid("uploaded_by").references(() => users.id, { onDelete: "set null" }),
    uploadedAt: timestamp("uploaded_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    /* Facet filters + counts: every facet column the filter bar GROUPs by. */
    index("assets_company_idx").on(t.company),
    index("assets_asset_type_idx").on(t.assetType),
    index("assets_subtype_id_idx").on(t.subtypeId),
    index("assets_project_id_idx").on(t.projectId),
    index("assets_campaign_id_idx").on(t.campaignId),
    index("assets_location_id_idx").on(t.locationId),
    index("assets_year_idx").on(t.year),
    index("assets_status_idx").on(t.status),
    /* Default grid sort: newest first. */
    index("assets_uploaded_at_idx").on(t.uploadedAt.desc()),
    /* Full-text search. */
    index("assets_search_tsv_idx").using("gin", t.searchTsv),
    /* Typo tolerance (requires pg_trgm — see header). */
    index("assets_title_trgm_idx").using("gin", sql`${t.title} gin_trgm_ops`),
  ],
);

/* -------------------------------------------------------------------------- */
/*  Asset renditions (worker pipeline output)                                 */
/* -------------------------------------------------------------------------- */

export const assetRenditions = pgTable(
  "asset_renditions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    assetId: uuid("asset_id")
      .notNull()
      .references(() => assets.id, { onDelete: "cascade" }),
    kind: renditionKindEnum("kind").notNull(),
    /** S3 key in kps-dam-derivatives. */
    s3Key: text("s3_key").notNull(),
    mime: text("mime").notNull(),
    bytes: bigint("bytes", { mode: "number" }).notNull(),
    width: integer("width"),
    height: integer("height"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    /* One rendition per kind per asset; re-runs of the pipeline upsert. */
    uniqueIndex("asset_renditions_asset_kind_uq").on(t.assetId, t.kind),
  ],
);

/* -------------------------------------------------------------------------- */
/*  Asset versions (file history behind the lightbox "Versions" tab)          */
/* -------------------------------------------------------------------------- */

/**
 * Immutable history of every original ever attached to an asset (Bynder
 * "Versions" parity). One row per version INCLUDING the live one, so the tab
 * can render the full list from this table alone and `version_no =
 * assets.current_version_no` identifies "current".
 *
 * Design notes
 * - `assets` keeps mirroring the current version's storage facts, so nothing
 *   in the app has to join to render a tile or serve a download. A "replace
 *   file" is: INSERT the new version row → UPDATE assets (original_key, mime,
 *   bytes, w/h, original_filename, current_version_no) in one transaction.
 * - CASCADE on asset_id: unlike download_events (an audit trail that must
 *   survive), versions are part of the asset itself — if the asset row ever
 *   really goes, its file history goes with it. Normal lifecycle is
 *   status = 'archived', which touches nothing here.
 * - SET NULL on uploaded_by, matching assets.uploaded_by: a departing user
 *   must not erase file history.
 * - The S3 originals of superseded versions are retained (each version has its
 *   own `original_key`); rollback = insert a new version pointing at an older
 *   key, never a mutate-in-place.
 */
export const assetVersions = pgTable(
  "asset_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    assetId: uuid("asset_id")
      .notNull()
      .references(() => assets.id, { onDelete: "cascade" }),
    /** 1-based, monotonic per asset. Version 1 is the original upload. */
    versionNo: integer("version_no").notNull(),
    /** S3 key of THIS version's original in kps-dam-originals. */
    originalKey: text("original_key").notNull(),
    /** Filename as uploaded for this version (may differ across versions). */
    originalFilename: text("original_filename"),
    bytes: bigint("bytes", { mode: "number" }),
    mime: text("mime"),
    width: integer("width"),
    height: integer("height"),
    /** Who uploaded this version; null for ETL-migrated / departed users. */
    uploadedBy: uuid("uploaded_by").references(() => users.id, { onDelete: "set null" }),
    /** Free-text changelog the uploader types in the replace-file dialog. */
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    /* No two rows may claim the same version number on one asset. */
    uniqueIndex("asset_versions_asset_version_uq").on(t.assetId, t.versionNo),
    /* The Versions tab: newest version first for a single asset. */
    index("asset_versions_asset_version_idx").on(t.assetId, t.versionNo.desc()),
  ],
);

/* -------------------------------------------------------------------------- */
/*  Tags junction                                                             */
/* -------------------------------------------------------------------------- */

export const assetTags = pgTable(
  "asset_tags",
  {
    assetId: uuid("asset_id")
      .notNull()
      .references(() => assets.id, { onDelete: "cascade" }),
    tagId: uuid("tag_id")
      .notNull()
      .references(() => tags.id, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ columns: [t.assetId, t.tagId] }),
    /* PK covers asset→tags; this covers tag→assets (tag facet counts). */
    index("asset_tags_tag_id_idx").on(t.tagId),
  ],
);

/* -------------------------------------------------------------------------- */
/*  Collections (388 at migration; 385 published with public links)           */
/* -------------------------------------------------------------------------- */

export const collections = pgTable(
  "collections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bynderId: text("bynder_id").unique(),
    name: text("name").notNull(),
    description: text("description"),
    coverAssetId: uuid("cover_asset_id").references(() => assets.id, {
      onDelete: "set null",
    }),
    /** Bynder collection owners map to Entra users by email during ETL. */
    ownerId: uuid("owner_id").references(() => users.id, { onDelete: "set null" }),
    /** The publish-online toggle: published collections get a share token. */
    isPublished: boolean("is_published").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("collections_owner_id_idx").on(t.ownerId)],
);

export const collectionAssets = pgTable(
  "collection_assets",
  {
    collectionId: uuid("collection_id")
      .notNull()
      .references(() => collections.id, { onDelete: "cascade" }),
    assetId: uuid("asset_id")
      .notNull()
      .references(() => assets.id, { onDelete: "cascade" }),
    /** Manual ordering within the collection (Bynder preserves curator order). */
    position: integer("position").notNull().default(0),
    addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.collectionId, t.assetId] }),
    /* "Which collections contain this asset?" (lightbox + delete guards). */
    index("collection_assets_asset_id_idx").on(t.assetId),
  ],
);

/**
 * Internal sharing of a collection with named colleagues — the data behind
 * "Shared with me" / "Received" (Bynder parity). Distinct from `shares`, which
 * mints anonymous public `/c/{token}` links; a member is a signed-in user with
 * a role. The collection's `owner_id` is implicit and never stored here.
 *
 *   viewer — may open the collection and download per the normal asset rules
 *   editor — may additionally add/remove assets and reorder
 */
export const collectionMembers = pgTable(
  "collection_members",
  {
    collectionId: uuid("collection_id")
      .notNull()
      .references(() => collections.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role").$type<CollectionMemberRole>().notNull().default("viewer"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.collectionId, t.userId] }),
    /* PK covers collection→members; this covers the "Shared with me" list. */
    index("collection_members_user_id_idx").on(t.userId),
  ],
);

/**
 * Named folders that hold collections (Bynder "Groups") — a second axis of
 * organisation over `collections`, owned by the user who created it.
 * `owner_id` is nullable + SET NULL for the same reason as collections.owner_id:
 * a departing user's structure survives them until an admin re-homes it.
 */
export const collectionGroups = pgTable(
  "collection_groups",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    ownerId: uuid("owner_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("collection_groups_owner_id_idx").on(t.ownerId)],
);

/**
 * Group ↔ collection membership. A collection may sit in several groups
 * (Bynder allows this), hence the composite PK rather than a group_id column
 * on `collections`. `position` is the manual order inside the group.
 */
export const collectionGroupMembers = pgTable(
  "collection_group_members",
  {
    groupId: uuid("group_id")
      .notNull()
      .references(() => collectionGroups.id, { onDelete: "cascade" }),
    collectionId: uuid("collection_id")
      .notNull()
      .references(() => collections.id, { onDelete: "cascade" }),
    position: integer("position").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.groupId, t.collectionId] }),
    /* "Which groups is this collection filed under?" */
    index("collection_group_members_collection_id_idx").on(t.collectionId),
  ],
);

/* -------------------------------------------------------------------------- */
/*  Public shares (/c/{token}) + legacy Bynder URL redirects                  */
/* -------------------------------------------------------------------------- */

export const shares = pgTable(
  "shares",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /**
     * 128-bit random token, base64url-encoded (22 chars) — the `/c/{token}`
     * public URL. Unguessable; revocation is a timestamp, not deletion, so
     * `view_count` and analytics survive.
     */
    token: text("token").notNull().unique(),
    kind: shareKindEnum("kind").notNull(),
    collectionId: uuid("collection_id").references(() => collections.id, {
      onDelete: "cascade",
    }),
    assetId: uuid("asset_id").references(() => assets.id, { onDelete: "cascade" }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    allowDownload: boolean("allow_download").notNull().default(true),
    /** Whether the share exposes the original file, not just derivatives. */
    allowOriginal: boolean("allow_original").notNull().default(false),
    /** Improvements over Bynder (PLAN Part 5, Phase 4 defaults). */
    passwordHash: text("password_hash"),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    viewCount: integer("view_count").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("shares_collection_id_idx").on(t.collectionId),
    index("shares_asset_id_idx").on(t.assetId),
    /* A share targets exactly one thing, matching its declared kind. */
    check(
      "shares_exactly_one_target",
      sql`(kind = 'collection' AND collection_id IS NOT NULL AND asset_id IS NULL) OR (kind = 'asset' AND asset_id IS NOT NULL AND collection_id IS NULL)`,
    ),
  ],
);

/**
 * Old Bynder public URLs (`/share/{GUID}`, `/web/{hash}/{slug}`) → 301 to the
 * new share. Seeded by the Step-0 crawl of all 385 published collections;
 * `hits` is monitored post-cutover (PLAN Part 4, Verification).
 */
export const legacyLinks = pgTable("legacy_links", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** Path exactly as Bynder served it, leading slash included. */
  oldPath: text("old_path").notNull().unique(),
  shareId: uuid("share_id")
    .notNull()
    .references(() => shares.id, { onDelete: "cascade" }),
  hits: integer("hits").notNull().default(0),
  lastHitAt: timestamp("last_hit_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/* -------------------------------------------------------------------------- */
/*  Audit + analytics                                                         */
/* -------------------------------------------------------------------------- */

/**
 * Download-reason audit trail (Bynder parity+). Every download — signed-URL
 * issue for originals or renditions — records who, what, and why.
 * RESTRICT on asset_id: assets are archived, never deleted, and audit rows
 * must survive; a hard delete with history present should fail loudly.
 */
export const downloadEvents = pgTable(
  "download_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    assetId: uuid("asset_id")
      .notNull()
      .references(() => assets.id, { onDelete: "restrict" }),
    /** Null when the download came through an anonymous public share. */
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    shareId: uuid("share_id").references(() => shares.id, { onDelete: "set null" }),
    /** 'original' or a rendition_kind value — what was actually served. */
    variant: text("variant").notNull().default("original"),
    /** Dropdown category from the reason dialog (e.g. 'client_proposal'). */
    reasonCategory: text("reason_category"),
    reasonText: text("reason_text"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("download_events_asset_id_idx").on(t.assetId),
    /* Per-client download reports + "top downloads this month" (Phase 4). */
    index("download_events_created_at_idx").on(t.createdAt.desc()),
  ],
);

/**
 * Generic analytics event stream (asset views, searches, share opens,
 * zero-result queries …). Loosely typed on purpose: `type` + jsonb payload;
 * the optional FKs make the common "top assets" / "share opens" rollups cheap.
 */
export const events = pgTable(
  "events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** e.g. 'asset_view' · 'search' · 'share_open' · 'login'. */
    type: text("type").notNull(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    assetId: uuid("asset_id").references(() => assets.id, { onDelete: "set null" }),
    shareId: uuid("share_id").references(() => shares.id, { onDelete: "set null" }),
    payload: jsonb("payload").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("events_type_created_at_idx").on(t.type, t.createdAt.desc()),
    index("events_asset_id_idx").on(t.assetId),
  ],
);

/* -------------------------------------------------------------------------- */
/*  Portal CMS (homepage + news)                                              */
/* -------------------------------------------------------------------------- */

export const newsPosts = pgTable(
  "news_posts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    slug: text("slug").notNull().unique(),
    title: text("title").notNull(),
    /** Markdown body, rendered by the portal. */
    body: text("body").notNull(),
    heroAssetId: uuid("hero_asset_id").references(() => assets.id, {
      onDelete: "set null",
    }),
    authorId: uuid("author_id").references(() => users.id, { onDelete: "set null" }),
    /** Null = draft. Homepage teaser shows the latest published posts. */
    publishedAt: timestamp("published_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("news_posts_published_at_idx").on(t.publishedAt.desc())],
);

/**
 * Curated homepage collection cards (~18 per brand in the audit). Each card
 * fronts a collection; `imageAssetId` optionally overrides the collection
 * cover for art-directed crops.
 */
export const homepageCards = pgTable(
  "homepage_cards",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    company: companyEnum("company").notNull(),
    collectionId: uuid("collection_id")
      .notNull()
      .references(() => collections.id, { onDelete: "cascade" }),
    /** Optional label override; defaults to the collection name in the UI. */
    title: text("title"),
    imageAssetId: uuid("image_asset_id").references(() => assets.id, {
      onDelete: "set null",
    }),
    position: integer("position").notNull().default(0),
    isVisible: boolean("is_visible").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("homepage_cards_company_position_idx").on(t.company, t.position)],
);

/* -------------------------------------------------------------------------- */
/*  Saved filters (per user)                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Named saved searches. `filters` stores the same URL-state shape nuqs
 * serialises into the address bar, so applying a saved filter is just a
 * router push. (Bynder's saved filters are not exportable — users recreate.)
 */
export const savedFilters = pgTable(
  "saved_filters",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    filters: jsonb("filters").$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("saved_filters_user_name_uq").on(t.userId, t.name)],
);

/* -------------------------------------------------------------------------- */
/*  Notifications (the nav bell — PLAN Part 1 "Nav: … notifications")         */
/* -------------------------------------------------------------------------- */

/**
 * In-app notification feed. One row per recipient, EXCEPT that `user_id NULL`
 * means "broadcast to every user" — cheaper than fanning out 50 rows for an
 * announcement. Consequence for readers: the unread badge is
 * `user_id = me OR user_id IS NULL`, and a broadcast cannot be marked read
 * per-user by writing `read_at` (a per-user dismissal table would be needed if
 * that is ever wanted — deliberately out of scope for the MVP).
 *
 * `kind` is open text (see NOTIFICATION_KINDS) so new kinds need no migration.
 * `href` is the deep link the row navigates to (e.g. `/media?mediaId=…`); the
 * optional asset/collection FKs exist so a deleted target can be detected and
 * the row rendered dead rather than 404-ing.
 */
export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Recipient. NULL = broadcast to all users. */
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").$type<NotificationKind>().notNull(),
    title: text("title").notNull(),
    body: text("body"),
    /** In-app deep link, app-relative (e.g. `/collections/{id}`). */
    href: text("href"),
    /** Who caused it (null for system/automated events). */
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    assetId: uuid("asset_id").references(() => assets.id, { onDelete: "set null" }),
    collectionId: uuid("collection_id").references(() => collections.id, {
      onDelete: "set null",
    }),
    /** Null = unread. Set (not deleted) so the feed keeps its history. */
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    /* Bell badge + per-user feed: WHERE user_id = $1 AND read_at IS NULL. */
    index("notifications_user_id_read_at_idx").on(t.userId, t.readAt),
    /* Feed order (and the broadcast scan, which has no user_id to filter on). */
    index("notifications_created_at_idx").on(t.createdAt.desc()),
  ],
);

/* -------------------------------------------------------------------------- */
/*  Migration bookkeeping                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Bynder → local id map; makes every ETL step idempotent and resumable
 * (PLAN Part 4). One row per Bynder entity; re-runs upsert by PK and skip
 * completed work. Also the mapping layer for metaproperty option ids
 * (PLAN gotcha: option values arrive as ids OR labels — hard-fail on
 * unmapped values, no silent drops).
 */
export const bynderMap = pgTable(
  "bynder_map",
  {
    /** 'asset' · 'collection' · 'tag' · 'metaproperty_option' · 'user'. */
    entityType: text("entity_type").notNull(),
    bynderId: text("bynder_id").notNull(),
    /** Our uuid once the entity has been created locally. */
    localId: uuid("local_id"),
    /** 'pending' → 'downloaded' → 'imported' | 'failed'. */
    status: text("status").notNull().default("pending"),
    /** Verification + diagnostics: expected bytes, checksums, error text … */
    detail: jsonb("detail").$type<Record<string, unknown>>(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.entityType, t.bynderId] }),
    index("bynder_map_status_idx").on(t.entityType, t.status),
  ],
);

/* -------------------------------------------------------------------------- */
/*  Semantic search (pgvector) — Phase 4, pulled forward to the local build   */
/* -------------------------------------------------------------------------- */

/**
 * One CLIP embedding per image asset (Task B1 AI search). Written by
 * scripts/ai-embed.mjs (local CLIP image encoder over the preview rendition);
 * read by apps/web/src/lib/assets/semantic.ts (`embedding <=> $queryVec`
 * cosine ranking). Requires `CREATE EXTENSION vector;` — provided by
 * scripts/pg-server.mjs locally (@electric-sql/pglite-pgvector) and by RDS/
 * Azure Flexible Server (pgvector supported) in deployed environments.
 *
 * Dimension 512 = CLIP ViT-B/32 (Xenova/clip-vit-base-patch32). `model`
 * records the encoder ('clip-vit-b32') so a future model swap can re-embed
 * incrementally and queries can refuse mismatched vectors.
 */
export const assetEmbeddings = pgTable(
  "asset_embeddings",
  {
    assetId: uuid("asset_id")
      .primaryKey()
      .references(() => assets.id, { onDelete: "cascade" }),
    embedding: vector("embedding", { dimensions: 512 }).notNull(),
    model: text("model").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("asset_embeddings_hnsw_idx").using(
      "hnsw",
      t.embedding.op("vector_cosine_ops"),
    ),
  ],
);

/* -------------------------------------------------------------------------- */
/*  Relations (Drizzle relational query API)                                  */
/* -------------------------------------------------------------------------- */

export const usersRelations = relations(users, ({ many }) => ({
  uploadedAssets: many(assets),
  collections: many(collections),
  savedFilters: many(savedFilters),
  shares: many(shares),
  /* Collections shared *with* this user ("Shared with me"). */
  collectionMemberships: many(collectionMembers),
  collectionGroups: many(collectionGroups),
  /**
   * `notifications` has TWO FKs to users, so both sides must name the relation
   * explicitly or Drizzle cannot tell recipient from actor.
   */
  notifications: many(notifications, { relationName: "notificationRecipient" }),
  actedNotifications: many(notifications, { relationName: "notificationActor" }),
}));

export const assetSubtypesRelations = relations(assetSubtypes, ({ many }) => ({
  assets: many(assets),
}));

export const projectsRelations = relations(projects, ({ many }) => ({
  assets: many(assets),
}));

export const campaignsRelations = relations(campaigns, ({ many }) => ({
  assets: many(assets),
}));

export const locationsRelations = relations(locations, ({ many }) => ({
  assets: many(assets),
}));

export const tagsRelations = relations(tags, ({ many }) => ({
  assetTags: many(assetTags),
}));

export const uploadBatchesRelations = relations(uploadBatches, ({ one, many }) => ({
  uploader: one(users, { fields: [uploadBatches.uploaderId], references: [users.id] }),
  assets: many(assets),
}));

export const assetsRelations = relations(assets, ({ one, many }) => ({
  subtype: one(assetSubtypes, { fields: [assets.subtypeId], references: [assetSubtypes.id] }),
  project: one(projects, { fields: [assets.projectId], references: [projects.id] }),
  campaign: one(campaigns, { fields: [assets.campaignId], references: [campaigns.id] }),
  location: one(locations, { fields: [assets.locationId], references: [locations.id] }),
  uploadBatch: one(uploadBatches, {
    fields: [assets.uploadBatchId],
    references: [uploadBatches.id],
  }),
  uploader: one(users, { fields: [assets.uploadedBy], references: [users.id] }),
  renditions: many(assetRenditions),
  versions: many(assetVersions),
  assetTags: many(assetTags),
  collectionAssets: many(collectionAssets),
  downloadEvents: many(downloadEvents),
}));

export const assetRenditionsRelations = relations(assetRenditions, ({ one }) => ({
  asset: one(assets, { fields: [assetRenditions.assetId], references: [assets.id] }),
}));

export const assetVersionsRelations = relations(assetVersions, ({ one }) => ({
  asset: one(assets, { fields: [assetVersions.assetId], references: [assets.id] }),
  uploader: one(users, { fields: [assetVersions.uploadedBy], references: [users.id] }),
}));

export const assetTagsRelations = relations(assetTags, ({ one }) => ({
  asset: one(assets, { fields: [assetTags.assetId], references: [assets.id] }),
  tag: one(tags, { fields: [assetTags.tagId], references: [tags.id] }),
}));

export const collectionsRelations = relations(collections, ({ one, many }) => ({
  owner: one(users, { fields: [collections.ownerId], references: [users.id] }),
  coverAsset: one(assets, { fields: [collections.coverAssetId], references: [assets.id] }),
  collectionAssets: many(collectionAssets),
  shares: many(shares),
  homepageCards: many(homepageCards),
  members: many(collectionMembers),
  groupMemberships: many(collectionGroupMembers),
}));

export const collectionAssetsRelations = relations(collectionAssets, ({ one }) => ({
  collection: one(collections, {
    fields: [collectionAssets.collectionId],
    references: [collections.id],
  }),
  asset: one(assets, { fields: [collectionAssets.assetId], references: [assets.id] }),
}));

export const collectionMembersRelations = relations(collectionMembers, ({ one }) => ({
  collection: one(collections, {
    fields: [collectionMembers.collectionId],
    references: [collections.id],
  }),
  user: one(users, { fields: [collectionMembers.userId], references: [users.id] }),
}));

export const collectionGroupsRelations = relations(collectionGroups, ({ one, many }) => ({
  owner: one(users, { fields: [collectionGroups.ownerId], references: [users.id] }),
  members: many(collectionGroupMembers),
}));

export const collectionGroupMembersRelations = relations(
  collectionGroupMembers,
  ({ one }) => ({
    group: one(collectionGroups, {
      fields: [collectionGroupMembers.groupId],
      references: [collectionGroups.id],
    }),
    collection: one(collections, {
      fields: [collectionGroupMembers.collectionId],
      references: [collections.id],
    }),
  }),
);

export const sharesRelations = relations(shares, ({ one, many }) => ({
  collection: one(collections, { fields: [shares.collectionId], references: [collections.id] }),
  asset: one(assets, { fields: [shares.assetId], references: [assets.id] }),
  creator: one(users, { fields: [shares.createdBy], references: [users.id] }),
  legacyLinks: many(legacyLinks),
  downloadEvents: many(downloadEvents),
}));

export const legacyLinksRelations = relations(legacyLinks, ({ one }) => ({
  share: one(shares, { fields: [legacyLinks.shareId], references: [shares.id] }),
}));

export const downloadEventsRelations = relations(downloadEvents, ({ one }) => ({
  asset: one(assets, { fields: [downloadEvents.assetId], references: [assets.id] }),
  user: one(users, { fields: [downloadEvents.userId], references: [users.id] }),
  share: one(shares, { fields: [downloadEvents.shareId], references: [shares.id] }),
}));

export const eventsRelations = relations(events, ({ one }) => ({
  user: one(users, { fields: [events.userId], references: [users.id] }),
  asset: one(assets, { fields: [events.assetId], references: [assets.id] }),
  share: one(shares, { fields: [events.shareId], references: [shares.id] }),
}));

export const newsPostsRelations = relations(newsPosts, ({ one }) => ({
  heroAsset: one(assets, { fields: [newsPosts.heroAssetId], references: [assets.id] }),
  author: one(users, { fields: [newsPosts.authorId], references: [users.id] }),
}));

export const homepageCardsRelations = relations(homepageCards, ({ one }) => ({
  collection: one(collections, {
    fields: [homepageCards.collectionId],
    references: [collections.id],
  }),
  imageAsset: one(assets, { fields: [homepageCards.imageAssetId], references: [assets.id] }),
}));

export const savedFiltersRelations = relations(savedFilters, ({ one }) => ({
  user: one(users, { fields: [savedFilters.userId], references: [users.id] }),
}));

export const notificationsRelations = relations(notifications, ({ one }) => ({
  /* relationName pairs these with usersRelations above (two FKs to users). */
  recipient: one(users, {
    fields: [notifications.userId],
    references: [users.id],
    relationName: "notificationRecipient",
  }),
  actor: one(users, {
    fields: [notifications.actorId],
    references: [users.id],
    relationName: "notificationActor",
  }),
  asset: one(assets, { fields: [notifications.assetId], references: [assets.id] }),
  collection: one(collections, {
    fields: [notifications.collectionId],
    references: [collections.id],
  }),
}));
