CREATE TYPE "public"."agent_credential_scope" AS ENUM('agent', 'executor');--> statement-breakpoint
CREATE TYPE "public"."execution_authorization_status" AS ENUM('issued', 'redeemed', 'succeeded', 'failed', 'expired', 'rejected');--> statement-breakpoint
CREATE TABLE "agent_execution_redeem_rate_limits" (
	"agent_id" uuid NOT NULL,
	"credential_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"request_count" smallint NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"window_started_at" timestamp with time zone NOT NULL,
	CONSTRAINT "agent_execution_redeem_rate_limits_organization_id_credential_id_pk" PRIMARY KEY("organization_id","credential_id"),
	CONSTRAINT "agent_execution_redeem_rate_limits_request_count_check" CHECK ("agent_execution_redeem_rate_limits"."request_count" between 1 and 1000)
);
--> statement-breakpoint
CREATE TABLE "execution_authorizations" (
	"agent_id" uuid NOT NULL,
	"approval_outcome" "approval_resolution_outcome",
	"approval_request_id" uuid,
	"approval_resolution_id" uuid,
	"authorization_decision_id" uuid NOT NULL,
	"authorization_request_id" uuid NOT NULL,
	"complete_idempotency_key_hash" "bytea",
	"complete_request_hash" "bytea",
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"decision_effect" "authorization_decision_effect" NOT NULL,
	"environment_id" uuid NOT NULL,
	"executor_credential_id" uuid,
	"expires_at" timestamp with time zone NOT NULL,
	"external_reference" varchar(128),
	"id" uuid PRIMARY KEY NOT NULL,
	"idempotency_key_hash" "bytea" NOT NULL,
	"issued_by_credential_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"presented_digest" "bytea",
	"redeem_idempotency_key_hash" "bytea",
	"redeemed_at" timestamp with time zone,
	"reference_hash" "bytea" NOT NULL,
	"request_digest" "bytea" NOT NULL,
	"result_code" varchar(64),
	"result_metadata" jsonb,
	"result_outcome" "execution_outcome",
	"schema_version" smallint NOT NULL,
	"status" "execution_authorization_status" DEFAULT 'issued' NOT NULL,
	CONSTRAINT "execution_authorizations_reference_unique" UNIQUE("reference_hash"),
	CONSTRAINT "execution_authorizations_decision_unique" UNIQUE("authorization_decision_id"),
	CONSTRAINT "execution_authorizations_org_scope_id_unique" UNIQUE("organization_id","environment_id","agent_id","authorization_request_id","authorization_decision_id","decision_effect","id"),
	CONSTRAINT "execution_authorizations_org_agent_idempotency_unique" UNIQUE("organization_id","agent_id","idempotency_key_hash"),
	CONSTRAINT "execution_authorizations_schema_version_check" CHECK ("execution_authorizations"."schema_version" = 1),
	CONSTRAINT "execution_authorizations_hash_lengths_check" CHECK (octet_length("execution_authorizations"."reference_hash") = 32 and octet_length("execution_authorizations"."request_digest") = 32 and octet_length("execution_authorizations"."idempotency_key_hash") = 32 and ("execution_authorizations"."presented_digest" is null or octet_length("execution_authorizations"."presented_digest") = 32) and ("execution_authorizations"."redeem_idempotency_key_hash" is null or octet_length("execution_authorizations"."redeem_idempotency_key_hash") = 32) and ("execution_authorizations"."complete_idempotency_key_hash" is null or octet_length("execution_authorizations"."complete_idempotency_key_hash") = 32) and ("execution_authorizations"."complete_request_hash" is null or octet_length("execution_authorizations"."complete_request_hash") = 32)),
	CONSTRAINT "execution_authorizations_expiry_check" CHECK ("execution_authorizations"."expires_at" > "execution_authorizations"."created_at"),
	CONSTRAINT "execution_authorizations_effect_approval_check" CHECK (("execution_authorizations"."decision_effect" = 'allow' and "execution_authorizations"."approval_request_id" is null and "execution_authorizations"."approval_resolution_id" is null and "execution_authorizations"."approval_outcome" is null) or ("execution_authorizations"."decision_effect" = 'approval_required' and "execution_authorizations"."approval_request_id" is not null and "execution_authorizations"."approval_resolution_id" is not null and "execution_authorizations"."approval_outcome" = 'approved')),
	CONSTRAINT "execution_authorizations_lifecycle_check" CHECK (("execution_authorizations"."status"::text = 'issued' and "execution_authorizations"."redeemed_at" is null and "execution_authorizations"."completed_at" is null and "execution_authorizations"."executor_credential_id" is null and "execution_authorizations"."result_outcome" is null and "execution_authorizations"."presented_digest" is null) or ("execution_authorizations"."status"::text = 'redeemed' and "execution_authorizations"."redeemed_at" is not null and "execution_authorizations"."completed_at" is null and "execution_authorizations"."executor_credential_id" is not null and "execution_authorizations"."result_outcome" is null and "execution_authorizations"."presented_digest" is not null and "execution_authorizations"."redeem_idempotency_key_hash" is not null) or ("execution_authorizations"."status"::text in ('succeeded', 'failed') and "execution_authorizations"."redeemed_at" is not null and "execution_authorizations"."completed_at" is not null and "execution_authorizations"."executor_credential_id" is not null and "execution_authorizations"."result_outcome"::text = "execution_authorizations"."status"::text and "execution_authorizations"."presented_digest" is not null and "execution_authorizations"."complete_idempotency_key_hash" is not null and "execution_authorizations"."complete_request_hash" is not null) or ("execution_authorizations"."status"::text = 'expired' and "execution_authorizations"."redeemed_at" is null and "execution_authorizations"."completed_at" is null and "execution_authorizations"."executor_credential_id" is null and "execution_authorizations"."result_outcome" is null) or ("execution_authorizations"."status"::text = 'rejected' and "execution_authorizations"."redeemed_at" is null and "execution_authorizations"."completed_at" is null and "execution_authorizations"."result_outcome" is null and "execution_authorizations"."presented_digest" is not null)),
	CONSTRAINT "execution_authorizations_result_code_check" CHECK ("execution_authorizations"."result_code" is null or "execution_authorizations"."result_code" ~ '^[A-Z][A-Z0-9_]{2,63}$'),
	CONSTRAINT "execution_authorizations_external_reference_check" CHECK ("execution_authorizations"."external_reference" is null or (char_length("execution_authorizations"."external_reference") between 1 and 128 and "execution_authorizations"."external_reference" = btrim("execution_authorizations"."external_reference") and "execution_authorizations"."external_reference" !~ '[[:cntrl:]]'))
);
--> statement-breakpoint
ALTER TABLE "agent_credentials" ADD COLUMN "credential_scope" "agent_credential_scope" DEFAULT 'agent' NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_execution_redeem_rate_limits" ADD CONSTRAINT "agent_execution_redeem_rate_limits_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_execution_redeem_rate_limits" ADD CONSTRAINT "agent_execution_redeem_rate_limits_credential_tenant_fk" FOREIGN KEY ("organization_id","agent_id","credential_id") REFERENCES "public"."agent_credentials"("organization_id","agent_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "execution_authorizations" ADD CONSTRAINT "execution_authorizations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "execution_authorizations" ADD CONSTRAINT "execution_authorizations_decision_tenant_fk" FOREIGN KEY ("organization_id","environment_id","agent_id","authorization_request_id","authorization_decision_id","decision_effect") REFERENCES "public"."authorization_decisions"("organization_id","environment_id","agent_id","request_id","id","effect") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "execution_authorizations" ADD CONSTRAINT "execution_authorizations_issued_by_tenant_fk" FOREIGN KEY ("organization_id","agent_id","issued_by_credential_id") REFERENCES "public"."agent_credentials"("organization_id","agent_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "execution_authorizations" ADD CONSTRAINT "execution_authorizations_executor_tenant_fk" FOREIGN KEY ("organization_id","agent_id","executor_credential_id") REFERENCES "public"."agent_credentials"("organization_id","agent_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "execution_authorizations" ADD CONSTRAINT "execution_authorizations_approval_request_tenant_fk" FOREIGN KEY ("organization_id","environment_id","agent_id","authorization_request_id","authorization_decision_id","approval_request_id") REFERENCES "public"."approval_requests"("organization_id","environment_id","agent_id","authorization_request_id","authorization_decision_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "execution_authorizations" ADD CONSTRAINT "execution_authorizations_approval_resolution_tenant_fk" FOREIGN KEY ("organization_id","approval_request_id","approval_resolution_id","approval_outcome") REFERENCES "public"."approval_resolutions"("organization_id","approval_request_id","id","outcome") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "execution_authorizations_org_created_idx" ON "execution_authorizations" USING btree ("organization_id","created_at","id");--> statement-breakpoint
CREATE INDEX "execution_authorizations_org_expiry_idx" ON "execution_authorizations" USING btree ("organization_id","expires_at");--> statement-breakpoint
ALTER TABLE "agent_credentials" ADD CONSTRAINT "agent_credentials_scope_check" CHECK ("agent_credentials"."credential_scope"::text in ('agent', 'executor'));