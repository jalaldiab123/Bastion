CREATE TYPE "public"."approval_resolution_outcome" AS ENUM('approved', 'rejected');--> statement-breakpoint
CREATE TABLE "agent_approval_status_rate_limits" (
	"agent_id" uuid NOT NULL,
	"credential_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"request_count" smallint NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"window_started_at" timestamp with time zone NOT NULL,
	CONSTRAINT "agent_approval_status_rate_limits_organization_id_credential_id_pk" PRIMARY KEY("organization_id","credential_id"),
	CONSTRAINT "agent_approval_status_rate_limits_request_count_check" CHECK ("agent_approval_status_rate_limits"."request_count" between 1 and 1000)
);
--> statement-breakpoint
CREATE TABLE "approval_requests" (
	"agent_id" uuid NOT NULL,
	"approval_context" jsonb,
	"authorization_decision_id" uuid NOT NULL,
	"authorization_request_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"decision_effect" "authorization_decision_effect" NOT NULL,
	"environment_id" uuid NOT NULL,
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"pending_expires_at" timestamp with time zone NOT NULL,
	"schema_version" smallint NOT NULL,
	CONSTRAINT "approval_requests_decision_unique" UNIQUE("authorization_decision_id"),
	CONSTRAINT "approval_requests_org_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "approval_requests_schema_version_check" CHECK ("approval_requests"."schema_version" = 1),
	CONSTRAINT "approval_requests_effect_check" CHECK ("approval_requests"."decision_effect" = 'approval_required'),
	CONSTRAINT "approval_requests_expiry_check" CHECK ("approval_requests"."pending_expires_at" > "approval_requests"."created_at"),
	CONSTRAINT "approval_requests_context_check" CHECK ("approval_requests"."approval_context" is null or (jsonb_typeof("approval_requests"."approval_context") = 'object' and jsonb_array_length(jsonb_path_query_array("approval_requests"."approval_context", '$.keyvalue()')) <= 16 and octet_length(convert_to("approval_requests"."approval_context"::text, 'UTF8')) <= 4112 and not jsonb_path_exists("approval_requests"."approval_context", '$.* ? (@.type() == "object" || @.type() == "array")')))
);
--> statement-breakpoint
CREATE TABLE "approval_resolutions" (
	"approval_request_id" uuid NOT NULL,
	"approved_valid_until" timestamp with time zone,
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"outcome" "approval_resolution_outcome" NOT NULL,
	"resolved_at" timestamp with time zone NOT NULL,
	"resolving_role_snapshot" "membership_role" NOT NULL,
	"resolved_by_user_id" uuid NOT NULL,
	"reviewer_note" varchar(500),
	"schema_version" smallint NOT NULL,
	CONSTRAINT "approval_resolutions_request_unique" UNIQUE("approval_request_id"),
	CONSTRAINT "approval_resolutions_schema_version_check" CHECK ("approval_resolutions"."schema_version" = 1),
	CONSTRAINT "approval_resolutions_validity_check" CHECK (("approval_resolutions"."outcome" = 'approved' and "approval_resolutions"."approved_valid_until" is not null and "approval_resolutions"."approved_valid_until" > "approval_resolutions"."resolved_at") or ("approval_resolutions"."outcome" = 'rejected' and "approval_resolutions"."approved_valid_until" is null))
);
--> statement-breakpoint
ALTER TABLE "authorization_decisions" ADD CONSTRAINT "authorization_decisions_approval_reference_unique" UNIQUE("organization_id","environment_id","agent_id","request_id","id","effect");--> statement-breakpoint
ALTER TABLE "agent_approval_status_rate_limits" ADD CONSTRAINT "agent_approval_status_rate_limits_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_approval_status_rate_limits" ADD CONSTRAINT "agent_approval_status_rate_limits_credential_tenant_fk" FOREIGN KEY ("organization_id","agent_id","credential_id") REFERENCES "public"."agent_credentials"("organization_id","agent_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_decision_tenant_fk" FOREIGN KEY ("organization_id","environment_id","agent_id","authorization_request_id","authorization_decision_id","decision_effect") REFERENCES "public"."authorization_decisions"("organization_id","environment_id","agent_id","request_id","id","effect") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_resolutions" ADD CONSTRAINT "approval_resolutions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_resolutions" ADD CONSTRAINT "approval_resolutions_resolved_by_user_id_users_id_fk" FOREIGN KEY ("resolved_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_resolutions" ADD CONSTRAINT "approval_resolutions_request_tenant_fk" FOREIGN KEY ("organization_id","approval_request_id") REFERENCES "public"."approval_requests"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "approval_requests_org_created_idx" ON "approval_requests" USING btree ("organization_id","created_at","id");--> statement-breakpoint
CREATE INDEX "approval_requests_agent_lookup_idx" ON "approval_requests" USING btree ("organization_id","environment_id","agent_id","id");--> statement-breakpoint
CREATE INDEX "approval_requests_org_expiry_idx" ON "approval_requests" USING btree ("organization_id","pending_expires_at");--> statement-breakpoint
CREATE INDEX "approval_resolutions_org_resolved_idx" ON "approval_resolutions" USING btree ("organization_id","resolved_at","id");
