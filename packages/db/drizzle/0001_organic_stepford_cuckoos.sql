CREATE TYPE "public"."audit_actor_type" AS ENUM('anonymous', 'system', 'user');--> statement-breakpoint
CREATE TYPE "public"."audit_outcome" AS ENUM('failure', 'success');--> statement-breakpoint
CREATE TYPE "public"."environment_status" AS ENUM('active', 'disabled');--> statement-breakpoint
CREATE TYPE "public"."environment_type" AS ENUM('sandbox', 'staging', 'production', 'custom');--> statement-breakpoint
CREATE TYPE "public"."membership_role" AS ENUM('owner', 'admin', 'security_admin', 'operator', 'viewer');--> statement-breakpoint
CREATE TYPE "public"."membership_status" AS ENUM('active', 'inactive');--> statement-breakpoint
CREATE TYPE "public"."organization_status" AS ENUM('active', 'disabled');--> statement-breakpoint
CREATE TYPE "public"."user_status" AS ENUM('active', 'disabled');--> statement-breakpoint
CREATE TABLE "audit_events" (
	"actor_type" "audit_actor_type" NOT NULL,
	"actor_user_id" uuid,
	"event_id" uuid PRIMARY KEY NOT NULL,
	"event_type" varchar(96) NOT NULL,
	"metadata" jsonb NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"organization_id" uuid,
	"outcome" "audit_outcome" NOT NULL,
	"reason_code" varchar(64),
	"request_id" varchar(128),
	"schema_version" smallint NOT NULL,
	"target_id" uuid,
	"target_type" varchar(64) NOT NULL,
	CONSTRAINT "audit_events_schema_version_check" CHECK ("audit_events"."schema_version" > 0)
);
--> statement-breakpoint
CREATE TABLE "environments" (
	"created_at" timestamp with time zone NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"id" uuid PRIMARY KEY NOT NULL,
	"key" varchar(63) NOT NULL,
	"name" varchar(120) NOT NULL,
	"organization_id" uuid NOT NULL,
	"status" "environment_status" NOT NULL,
	"type" "environment_type" NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "environments_org_key_unique" UNIQUE("organization_id","key"),
	CONSTRAINT "environments_org_id_unique" UNIQUE("organization_id","id")
);
--> statement-breakpoint
CREATE TABLE "organization_memberships" (
	"created_at" timestamp with time zone NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"role" "membership_role" NOT NULL,
	"status" "membership_status" NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"user_id" uuid NOT NULL,
	CONSTRAINT "organization_memberships_org_user_unique" UNIQUE("organization_id","user_id"),
	CONSTRAINT "organization_memberships_org_id_unique" UNIQUE("organization_id","id")
);
--> statement-breakpoint
CREATE TABLE "organizations" (
	"created_at" timestamp with time zone NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"id" uuid PRIMARY KEY NOT NULL,
	"name" varchar(120) NOT NULL,
	"slug" varchar(63) NOT NULL,
	"status" "organization_status" NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "organizations_slug_check" CHECK ("organizations"."slug" ~ '^[a-z0-9][a-z0-9-]*[a-z0-9]$')
);
--> statement-breakpoint
CREATE TABLE "user_sessions" (
	"active_organization_id" uuid,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"id" uuid PRIMARY KEY NOT NULL,
	"last_used_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"token_verifier" varchar(64) NOT NULL,
	"verifier_version" smallint NOT NULL,
	"user_id" uuid NOT NULL,
	CONSTRAINT "user_sessions_verifier_length_check" CHECK (char_length("user_sessions"."token_verifier") = 64),
	CONSTRAINT "user_sessions_verifier_version_check" CHECK ("user_sessions"."verifier_version" = 1)
);
--> statement-breakpoint
CREATE TABLE "users" (
	"created_at" timestamp with time zone NOT NULL,
	"display_name" varchar(120) NOT NULL,
	"id" uuid PRIMARY KEY NOT NULL,
	"identity_provider" varchar(32) NOT NULL,
	"identity_subject" varchar(128) NOT NULL,
	"normalized_email" varchar(320) NOT NULL,
	"status" "user_status" NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "users_normalized_email_check" CHECK ("users"."normalized_email" = lower(btrim("users"."normalized_email")))
);
--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "environments" ADD CONSTRAINT "environments_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "environments" ADD CONSTRAINT "environments_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_memberships" ADD CONSTRAINT "organization_memberships_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_memberships" ADD CONSTRAINT "organization_memberships_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_memberships" ADD CONSTRAINT "organization_memberships_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_sessions" ADD CONSTRAINT "user_sessions_active_organization_id_organizations_id_fk" FOREIGN KEY ("active_organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_sessions" ADD CONSTRAINT "user_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_sessions" ADD CONSTRAINT "user_sessions_active_membership_fk" FOREIGN KEY ("active_organization_id","user_id") REFERENCES "public"."organization_memberships"("organization_id","user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_events_org_time_idx" ON "audit_events" USING btree ("organization_id","occurred_at");--> statement-breakpoint
CREATE INDEX "audit_events_actor_time_idx" ON "audit_events" USING btree ("actor_user_id","occurred_at");--> statement-breakpoint
CREATE INDEX "audit_events_type_time_idx" ON "audit_events" USING btree ("event_type","occurred_at");--> statement-breakpoint
CREATE INDEX "environments_org_status_idx" ON "environments" USING btree ("organization_id","status");--> statement-breakpoint
CREATE INDEX "environments_org_type_idx" ON "environments" USING btree ("organization_id","type");--> statement-breakpoint
CREATE INDEX "organization_memberships_user_lookup_idx" ON "organization_memberships" USING btree ("user_id","status","organization_id");--> statement-breakpoint
CREATE INDEX "organization_memberships_org_role_idx" ON "organization_memberships" USING btree ("organization_id","status","role");--> statement-breakpoint
CREATE UNIQUE INDEX "organizations_slug_unique" ON "organizations" USING btree ("slug");--> statement-breakpoint
CREATE UNIQUE INDEX "user_sessions_verifier_unique" ON "user_sessions" USING btree ("token_verifier");--> statement-breakpoint
CREATE INDEX "user_sessions_user_state_idx" ON "user_sessions" USING btree ("user_id","revoked_at","expires_at");--> statement-breakpoint
CREATE INDEX "user_sessions_expires_idx" ON "user_sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "user_sessions_active_org_idx" ON "user_sessions" USING btree ("active_organization_id");--> statement-breakpoint
CREATE UNIQUE INDEX "users_normalized_email_unique" ON "users" USING btree ("normalized_email");--> statement-breakpoint
CREATE UNIQUE INDEX "users_identity_unique" ON "users" USING btree ("identity_provider","identity_subject");