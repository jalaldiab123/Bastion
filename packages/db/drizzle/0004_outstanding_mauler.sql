CREATE TYPE "public"."policy_status" AS ENUM('active', 'archived');--> statement-breakpoint
CREATE TYPE "public"."policy_version_status" AS ENUM('draft', 'published');--> statement-breakpoint
CREATE TABLE "policies" (
	"active_version_id" uuid,
	"created_at" timestamp with time zone NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"description" varchar(500),
	"display_name" varchar(120) NOT NULL,
	"environment_id" uuid NOT NULL,
	"id" uuid PRIMARY KEY NOT NULL,
	"key" varchar(63) NOT NULL,
	"organization_id" uuid NOT NULL,
	"status" "policy_status" NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "policies_org_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "policies_org_environment_key_unique" UNIQUE("organization_id","environment_id","key"),
	CONSTRAINT "policies_key_check" CHECK (char_length("policies"."key") between 3 and 63 and "policies"."key" = lower(btrim("policies"."key")) and "policies"."key" ~ '^[a-z0-9][a-z0-9-]*[a-z0-9]$')
);
--> statement-breakpoint
CREATE TABLE "policy_versions" (
	"created_at" timestamp with time zone NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"document" jsonb NOT NULL,
	"document_hash" "bytea" NOT NULL,
	"draft_revision" integer NOT NULL,
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"policy_id" uuid NOT NULL,
	"published_at" timestamp with time zone,
	"published_by_user_id" uuid,
	"status" "policy_version_status" NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"version_number" integer NOT NULL,
	CONSTRAINT "policy_versions_org_policy_id_unique" UNIQUE("organization_id","policy_id","id"),
	CONSTRAINT "policy_versions_org_policy_number_unique" UNIQUE("organization_id","policy_id","version_number"),
	CONSTRAINT "policy_versions_document_hash_length_check" CHECK (octet_length("policy_versions"."document_hash") = 32),
	CONSTRAINT "policy_versions_draft_revision_check" CHECK ("policy_versions"."draft_revision" > 0),
	CONSTRAINT "policy_versions_version_number_check" CHECK ("policy_versions"."version_number" > 0),
	CONSTRAINT "policy_versions_publication_state_check" CHECK (("policy_versions"."status" = 'draft' and "policy_versions"."published_at" is null and "policy_versions"."published_by_user_id" is null) or ("policy_versions"."status" = 'published' and "policy_versions"."published_at" is not null and "policy_versions"."published_by_user_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "policies" ADD CONSTRAINT "policies_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "policies" ADD CONSTRAINT "policies_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "policies" ADD CONSTRAINT "policies_environment_tenant_fk" FOREIGN KEY ("organization_id","environment_id") REFERENCES "public"."environments"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "policies" ADD CONSTRAINT "policies_active_version_tenant_fk" FOREIGN KEY ("organization_id","id","active_version_id") REFERENCES "public"."policy_versions"("organization_id","policy_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "policy_versions" ADD CONSTRAINT "policy_versions_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "policy_versions" ADD CONSTRAINT "policy_versions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "policy_versions" ADD CONSTRAINT "policy_versions_published_by_user_id_users_id_fk" FOREIGN KEY ("published_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "policy_versions" ADD CONSTRAINT "policy_versions_policy_tenant_fk" FOREIGN KEY ("organization_id","policy_id") REFERENCES "public"."policies"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "policies_org_environment_status_idx" ON "policies" USING btree ("organization_id","environment_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "policy_versions_one_draft_unique" ON "policy_versions" USING btree ("organization_id","policy_id") WHERE "policy_versions"."status" = 'draft';--> statement-breakpoint
CREATE INDEX "policy_versions_org_policy_status_idx" ON "policy_versions" USING btree ("organization_id","policy_id","status","version_number");