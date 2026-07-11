CREATE TYPE "public"."agent_status" AS ENUM('active', 'disabled');--> statement-breakpoint
CREATE TABLE "agent_credentials" (
	"agent_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"expires_at" timestamp with time zone,
	"id" uuid PRIMARY KEY NOT NULL,
	"label" varchar(120) NOT NULL,
	"last_used_at" timestamp with time zone,
	"organization_id" uuid NOT NULL,
	"public_prefix" varchar(64) NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_by_user_id" uuid,
	"verifier" "bytea" NOT NULL,
	"verifier_version" smallint NOT NULL,
	CONSTRAINT "agent_credentials_verifier_length_check" CHECK (octet_length("agent_credentials"."verifier") = 32),
	CONSTRAINT "agent_credentials_verifier_version_check" CHECK ("agent_credentials"."verifier_version" = 1),
	CONSTRAINT "agent_credentials_expiration_check" CHECK ("agent_credentials"."expires_at" is null or "agent_credentials"."expires_at" > "agent_credentials"."created_at"),
	CONSTRAINT "agent_credentials_revocation_check" CHECK (("agent_credentials"."revoked_at" is null) = ("agent_credentials"."revoked_by_user_id" is null))
);
--> statement-breakpoint
CREATE TABLE "agents" (
	"created_at" timestamp with time zone NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"description" varchar(500),
	"disabled_at" timestamp with time zone,
	"display_name" varchar(120) NOT NULL,
	"environment_id" uuid NOT NULL,
	"id" uuid PRIMARY KEY NOT NULL,
	"key" varchar(63) NOT NULL,
	"organization_id" uuid NOT NULL,
	"status" "agent_status" NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "agents_org_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "agents_org_environment_key_unique" UNIQUE("organization_id","environment_id","key"),
	CONSTRAINT "agents_key_check" CHECK (char_length("agents"."key") between 3 and 63 and "agents"."key" = lower(btrim("agents"."key")) and "agents"."key" ~ '^[a-z0-9][a-z0-9-]*[a-z0-9]$'),
	CONSTRAINT "agents_status_disabled_at_check" CHECK (("agents"."status" = 'active' and "agents"."disabled_at" is null) or ("agents"."status" = 'disabled' and "agents"."disabled_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "agent_credentials" ADD CONSTRAINT "agent_credentials_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_credentials" ADD CONSTRAINT "agent_credentials_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_credentials" ADD CONSTRAINT "agent_credentials_revoked_by_user_id_users_id_fk" FOREIGN KEY ("revoked_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_credentials" ADD CONSTRAINT "agent_credentials_agent_tenant_fk" FOREIGN KEY ("organization_id","agent_id") REFERENCES "public"."agents"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_environment_tenant_fk" FOREIGN KEY ("organization_id","environment_id") REFERENCES "public"."environments"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_credentials_verifier_unique" ON "agent_credentials" USING btree ("verifier");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_credentials_public_prefix_unique" ON "agent_credentials" USING btree ("public_prefix");--> statement-breakpoint
CREATE INDEX "agent_credentials_org_agent_state_idx" ON "agent_credentials" USING btree ("organization_id","agent_id","revoked_at","expires_at");--> statement-breakpoint
CREATE INDEX "agents_org_environment_status_idx" ON "agents" USING btree ("organization_id","environment_id","status");