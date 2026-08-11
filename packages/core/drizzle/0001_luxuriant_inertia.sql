-- pgvector (schema.ts asset_embeddings): must precede the vector(512) column
-- and the HNSW index below. Locally provided by scripts/pg-server.mjs
-- (@electric-sql/pglite-pgvector); RDS pg16 / Azure Flexible Server ship it.
-- Hand-prepended — drizzle-kit does not manage extensions; keep this line if
-- this file is ever regenerated.
CREATE EXTENSION IF NOT EXISTS vector;--> statement-breakpoint
CREATE TABLE "asset_embeddings" (
	"asset_id" uuid PRIMARY KEY NOT NULL,
	"embedding" vector(512) NOT NULL,
	"model" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "asset_embeddings" ADD CONSTRAINT "asset_embeddings_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "asset_embeddings_hnsw_idx" ON "asset_embeddings" USING hnsw ("embedding" vector_cosine_ops);