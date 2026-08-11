CREATE TABLE "asset_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"asset_id" uuid NOT NULL,
	"version_no" integer NOT NULL,
	"original_key" text NOT NULL,
	"original_filename" text,
	"bytes" bigint,
	"mime" text,
	"width" integer,
	"height" integer,
	"uploaded_by" uuid,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN "current_version_no" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "asset_versions" ADD CONSTRAINT "asset_versions_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_versions" ADD CONSTRAINT "asset_versions_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "asset_versions_asset_version_uq" ON "asset_versions" USING btree ("asset_id","version_no");--> statement-breakpoint
CREATE INDEX "asset_versions_asset_version_idx" ON "asset_versions" USING btree ("asset_id","version_no" DESC NULLS LAST);