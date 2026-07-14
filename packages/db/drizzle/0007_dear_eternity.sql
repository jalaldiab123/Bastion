CREATE TYPE "public"."execution_outcome" AS ENUM('succeeded', 'failed');--> statement-breakpoint
CREATE TABLE "agent_execution_status_rate_limits" (
	"agent_id" uuid NOT NULL,
	"credential_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"request_count" smallint NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"window_started_at" timestamp with time zone NOT NULL,
	CONSTRAINT "agent_execution_status_rate_limits_organization_id_credential_id_pk" PRIMARY KEY("organization_id","credential_id"),
	CONSTRAINT "agent_execution_status_rate_limits_request_count_check" CHECK ("agent_execution_status_rate_limits"."request_count" between 1 and 1000)
);
--> statement-breakpoint
CREATE TABLE "agent_execution_write_rate_limits" (
	"agent_id" uuid NOT NULL,
	"credential_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"request_count" smallint NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"window_started_at" timestamp with time zone NOT NULL,
	CONSTRAINT "agent_execution_write_rate_limits_organization_id_credential_id_pk" PRIMARY KEY("organization_id","credential_id"),
	CONSTRAINT "agent_execution_write_rate_limits_request_count_check" CHECK ("agent_execution_write_rate_limits"."request_count" between 1 and 1000)
);
--> statement-breakpoint
CREATE TABLE "execution_results" (
	"agent_id" uuid NOT NULL,
	"execution_id" uuid NOT NULL,
	"id" uuid PRIMARY KEY NOT NULL,
	"idempotency_key_hash" "bytea" NOT NULL,
	"organization_id" uuid NOT NULL,
	"outcome" "execution_outcome" NOT NULL,
	"reported_at" timestamp with time zone NOT NULL,
	"reporting_credential_id" uuid NOT NULL,
	"request_hash" "bytea" NOT NULL,
	"result_code" varchar(64),
	"result_metadata" jsonb,
	"schema_version" smallint NOT NULL,
	"environment_id" uuid NOT NULL,
	CONSTRAINT "execution_results_execution_unique" UNIQUE("execution_id"),
	CONSTRAINT "execution_results_org_agent_idempotency_unique" UNIQUE("organization_id","agent_id","idempotency_key_hash"),
	CONSTRAINT "execution_results_schema_version_check" CHECK ("execution_results"."schema_version" = 1),
	CONSTRAINT "execution_results_hash_lengths_check" CHECK (octet_length("execution_results"."idempotency_key_hash") = 32 and octet_length("execution_results"."request_hash") = 32),
	CONSTRAINT "execution_results_result_code_check" CHECK ("execution_results"."result_code" is null or "execution_results"."result_code" ~ '^[A-Z][A-Z0-9_]{2,63}$'),
	CONSTRAINT "execution_results_metadata_check" CHECK ("execution_results"."result_metadata" is null or (jsonb_typeof("execution_results"."result_metadata") = 'object' and jsonb_array_length(jsonb_path_query_array("execution_results"."result_metadata", '$.keyvalue()')) <= 16 and octet_length(convert_to("execution_results"."result_metadata"::text, 'UTF8')) <= 4112 and not jsonb_path_exists("execution_results"."result_metadata", '$.* ? (@.type() == "object" || @.type() == "array")')))
);
--> statement-breakpoint
CREATE TABLE "executions" (
	"agent_id" uuid NOT NULL,
	"approval_outcome" "approval_resolution_outcome",
	"approval_request_id" uuid,
	"approval_resolution_id" uuid,
	"authorization_decision_id" uuid NOT NULL,
	"authorization_request_id" uuid NOT NULL,
	"decision_effect" "authorization_decision_effect" NOT NULL,
	"environment_id" uuid NOT NULL,
	"external_reference" varchar(128),
	"id" uuid PRIMARY KEY NOT NULL,
	"idempotency_key_hash" "bytea" NOT NULL,
	"organization_id" uuid NOT NULL,
	"reporting_credential_id" uuid NOT NULL,
	"request_hash" "bytea" NOT NULL,
	"schema_version" smallint NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	CONSTRAINT "executions_decision_unique" UNIQUE("authorization_decision_id"),
	CONSTRAINT "executions_org_scope_id_unique" UNIQUE("organization_id","environment_id","agent_id","id"),
	CONSTRAINT "executions_org_agent_idempotency_unique" UNIQUE("organization_id","agent_id","idempotency_key_hash"),
	CONSTRAINT "executions_schema_version_check" CHECK ("executions"."schema_version" = 1),
	CONSTRAINT "executions_hash_lengths_check" CHECK (octet_length("executions"."idempotency_key_hash") = 32 and octet_length("executions"."request_hash") = 32),
	CONSTRAINT "executions_effect_approval_check" CHECK (("executions"."decision_effect" = 'allow' and "executions"."approval_request_id" is null and "executions"."approval_resolution_id" is null and "executions"."approval_outcome" is null) or ("executions"."decision_effect" = 'approval_required' and "executions"."approval_request_id" is not null and "executions"."approval_resolution_id" is not null and "executions"."approval_outcome" = 'approved')),
	CONSTRAINT "executions_external_reference_check" CHECK ("executions"."external_reference" is null or (char_length("executions"."external_reference") between 1 and 128 and "executions"."external_reference" = btrim("executions"."external_reference") and "executions"."external_reference" !~ '[[:cntrl:]]'))
);
--> statement-breakpoint
ALTER TABLE "agent_execution_status_rate_limits" ADD CONSTRAINT "agent_execution_status_rate_limits_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_execution_status_rate_limits" ADD CONSTRAINT "agent_execution_status_rate_limits_credential_tenant_fk" FOREIGN KEY ("organization_id","agent_id","credential_id") REFERENCES "public"."agent_credentials"("organization_id","agent_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_execution_write_rate_limits" ADD CONSTRAINT "agent_execution_write_rate_limits_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_execution_write_rate_limits" ADD CONSTRAINT "agent_execution_write_rate_limits_credential_tenant_fk" FOREIGN KEY ("organization_id","agent_id","credential_id") REFERENCES "public"."agent_credentials"("organization_id","agent_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "execution_results" ADD CONSTRAINT "execution_results_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "execution_results" ADD CONSTRAINT "execution_results_execution_tenant_fk" FOREIGN KEY ("organization_id","environment_id","agent_id","execution_id") REFERENCES "public"."executions"("organization_id","environment_id","agent_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "execution_results" ADD CONSTRAINT "execution_results_reporting_credential_tenant_fk" FOREIGN KEY ("organization_id","agent_id","reporting_credential_id") REFERENCES "public"."agent_credentials"("organization_id","agent_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_execution_reference_unique" UNIQUE("organization_id","environment_id","agent_id","authorization_request_id","authorization_decision_id","id");--> statement-breakpoint
ALTER TABLE "approval_resolutions" ADD CONSTRAINT "approval_resolutions_execution_reference_unique" UNIQUE("organization_id","approval_request_id","id","outcome");--> statement-breakpoint
ALTER TABLE "executions" ADD CONSTRAINT "executions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "executions" ADD CONSTRAINT "executions_decision_tenant_fk" FOREIGN KEY ("organization_id","environment_id","agent_id","authorization_request_id","authorization_decision_id","decision_effect") REFERENCES "public"."authorization_decisions"("organization_id","environment_id","agent_id","request_id","id","effect") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "executions" ADD CONSTRAINT "executions_reporting_credential_tenant_fk" FOREIGN KEY ("organization_id","agent_id","reporting_credential_id") REFERENCES "public"."agent_credentials"("organization_id","agent_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "executions" ADD CONSTRAINT "executions_approval_request_tenant_fk" FOREIGN KEY ("organization_id","environment_id","agent_id","authorization_request_id","authorization_decision_id","approval_request_id") REFERENCES "public"."approval_requests"("organization_id","environment_id","agent_id","authorization_request_id","authorization_decision_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "executions" ADD CONSTRAINT "executions_approval_resolution_tenant_fk" FOREIGN KEY ("organization_id","approval_request_id","approval_resolution_id","approval_outcome") REFERENCES "public"."approval_resolutions"("organization_id","approval_request_id","id","outcome") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "execution_results_org_reported_idx" ON "execution_results" USING btree ("organization_id","reported_at","id");--> statement-breakpoint
CREATE INDEX "executions_org_started_idx" ON "executions" USING btree ("organization_id","started_at","id");--> statement-breakpoint
CREATE INDEX "executions_agent_started_idx" ON "executions" USING btree ("organization_id","agent_id","started_at");
