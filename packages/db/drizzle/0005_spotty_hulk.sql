CREATE TYPE "public"."authorization_decision_effect" AS ENUM('allow', 'deny', 'approval_required');--> statement-breakpoint
CREATE TABLE "agent_authorization_rate_limits" (
	"agent_id" uuid NOT NULL,
	"credential_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"request_count" smallint NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"window_started_at" timestamp with time zone NOT NULL,
	CONSTRAINT "agent_authorization_rate_limits_organization_id_credential_id_pk" PRIMARY KEY("organization_id","credential_id"),
	CONSTRAINT "agent_authorization_rate_limits_request_count_check" CHECK ("agent_authorization_rate_limits"."request_count" between 1 and 1000)
);
--> statement-breakpoint
CREATE TABLE "authorization_decisions" (
	"agent_id" uuid NOT NULL,
	"decided_at" timestamp with time zone NOT NULL,
	"defaulted" boolean NOT NULL,
	"effect" "authorization_decision_effect" NOT NULL,
	"engine_version" varchar(32) NOT NULL,
	"environment_id" uuid NOT NULL,
	"evaluated_policy_count" smallint NOT NULL,
	"evaluation_duration_microseconds" integer NOT NULL,
	"id" uuid PRIMARY KEY NOT NULL,
	"matched_rule_count" smallint NOT NULL,
	"matched_rules" jsonb NOT NULL,
	"organization_id" uuid NOT NULL,
	"policy_snapshot" jsonb NOT NULL,
	"policy_snapshot_hash" "bytea" NOT NULL,
	"reason_code" varchar(64) NOT NULL,
	"request_id" uuid NOT NULL,
	"system_failure" boolean NOT NULL,
	CONSTRAINT "authorization_decisions_request_unique" UNIQUE("request_id"),
	CONSTRAINT "authorization_decisions_snapshot_hash_length_check" CHECK (octet_length("authorization_decisions"."policy_snapshot_hash") = 32),
	CONSTRAINT "authorization_decisions_counts_check" CHECK ("authorization_decisions"."evaluated_policy_count" between 0 and 32 and "authorization_decisions"."matched_rule_count" between 0 and 1024 and "authorization_decisions"."evaluation_duration_microseconds" between 0 and 2147483647),
	CONSTRAINT "authorization_decisions_evidence_arrays_check" CHECK (jsonb_typeof("authorization_decisions"."policy_snapshot") = 'array' and jsonb_array_length("authorization_decisions"."policy_snapshot") = "authorization_decisions"."evaluated_policy_count" and jsonb_typeof("authorization_decisions"."matched_rules") = 'array' and jsonb_array_length("authorization_decisions"."matched_rules") = "authorization_decisions"."matched_rule_count"),
	CONSTRAINT "authorization_decisions_failure_effect_check" CHECK ((not "authorization_decisions"."system_failure" or "authorization_decisions"."effect" = 'deny') and (not "authorization_decisions"."defaulted" or ("authorization_decisions"."effect" = 'deny' and not "authorization_decisions"."system_failure"))),
	CONSTRAINT "authorization_decisions_reason_code_check" CHECK ("authorization_decisions"."reason_code" ~ '^[A-Z][A-Z0-9_]{2,63}$')
);
--> statement-breakpoint
CREATE TABLE "authorization_requests" (
	"action" varchar(64) NOT NULL,
	"agent_id" uuid NOT NULL,
	"attributes_hash" "bytea" NOT NULL,
	"credential_id" uuid NOT NULL,
	"environment_id" uuid NOT NULL,
	"id" uuid PRIMARY KEY NOT NULL,
	"idempotency_key_hash" "bytea" NOT NULL,
	"organization_id" uuid NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"request_hash" "bytea" NOT NULL,
	"resource_type" varchar(64),
	"schema_version" smallint NOT NULL,
	"tool" varchar(64) NOT NULL,
	CONSTRAINT "authorization_requests_org_scope_id_unique" UNIQUE("organization_id","environment_id","agent_id","id"),
	CONSTRAINT "authorization_requests_org_agent_idempotency_unique" UNIQUE("organization_id","agent_id","idempotency_key_hash"),
	CONSTRAINT "authorization_requests_schema_version_check" CHECK ("authorization_requests"."schema_version" = 1),
	CONSTRAINT "authorization_requests_hash_lengths_check" CHECK (octet_length("authorization_requests"."idempotency_key_hash") = 32 and octet_length("authorization_requests"."request_hash") = 32 and octet_length("authorization_requests"."attributes_hash") = 32),
	CONSTRAINT "authorization_requests_identifiers_check" CHECK ("authorization_requests"."tool" ~ '^[a-z][a-z0-9._-]*$' and "authorization_requests"."action" ~ '^[a-z][a-z0-9._-]*$' and ("authorization_requests"."resource_type" is null or "authorization_requests"."resource_type" ~ '^[a-z][a-z0-9._-]*$'))
);
--> statement-breakpoint
ALTER TABLE "agent_credentials" ADD CONSTRAINT "agent_credentials_org_agent_id_unique" UNIQUE("organization_id","agent_id","id");--> statement-breakpoint
ALTER TABLE "agent_authorization_rate_limits" ADD CONSTRAINT "agent_authorization_rate_limits_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_authorization_rate_limits" ADD CONSTRAINT "agent_authorization_rate_limits_credential_tenant_fk" FOREIGN KEY ("organization_id","agent_id","credential_id") REFERENCES "public"."agent_credentials"("organization_id","agent_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "authorization_decisions" ADD CONSTRAINT "authorization_decisions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "authorization_decisions" ADD CONSTRAINT "authorization_decisions_request_tenant_fk" FOREIGN KEY ("organization_id","environment_id","agent_id","request_id") REFERENCES "public"."authorization_requests"("organization_id","environment_id","agent_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "authorization_requests" ADD CONSTRAINT "authorization_requests_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "authorization_requests" ADD CONSTRAINT "authorization_requests_environment_tenant_fk" FOREIGN KEY ("organization_id","environment_id") REFERENCES "public"."environments"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "authorization_requests" ADD CONSTRAINT "authorization_requests_agent_tenant_fk" FOREIGN KEY ("organization_id","agent_id") REFERENCES "public"."agents"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "authorization_requests" ADD CONSTRAINT "authorization_requests_credential_tenant_fk" FOREIGN KEY ("organization_id","agent_id","credential_id") REFERENCES "public"."agent_credentials"("organization_id","agent_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "authorization_decisions_org_decided_idx" ON "authorization_decisions" USING btree ("organization_id","decided_at","id");--> statement-breakpoint
CREATE INDEX "authorization_requests_org_received_idx" ON "authorization_requests" USING btree ("organization_id","received_at","id");--> statement-breakpoint
CREATE INDEX "authorization_requests_org_agent_received_idx" ON "authorization_requests" USING btree ("organization_id","agent_id","received_at");
