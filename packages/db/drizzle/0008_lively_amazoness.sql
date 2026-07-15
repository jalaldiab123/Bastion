CREATE TYPE "public"."incident_event_type" AS ENUM('created', 'note_added', 'status_changed', 'severity_changed', 'action_linked');--> statement-breakpoint
CREATE TYPE "public"."incident_severity" AS ENUM('low', 'medium', 'high', 'critical');--> statement-breakpoint
CREATE TYPE "public"."incident_status" AS ENUM('open', 'investigating', 'resolved');--> statement-breakpoint
CREATE TYPE "public"."telemetry_capture_mode" AS ENUM('reject', 'allow_safe', 'allowlist');--> statement-breakpoint
CREATE TYPE "public"."telemetry_key_disposition" AS ENUM('allow', 'block');--> statement-breakpoint
CREATE TYPE "public"."telemetry_metadata_category" AS ENUM('result_metadata', 'approval_context');--> statement-breakpoint
CREATE TABLE "incident_action_links" (
	"authorization_request_id" uuid NOT NULL,
	"incident_id" uuid NOT NULL,
	"linked_at" timestamp with time zone NOT NULL,
	"linked_by_user_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	CONSTRAINT "incident_action_links_organization_id_incident_id_authorization_request_id_pk" PRIMARY KEY("organization_id","incident_id","authorization_request_id")
);
--> statement-breakpoint
CREATE TABLE "incident_events" (
	"actor_user_id" uuid NOT NULL,
	"authorization_request_id" uuid,
	"event_type" "incident_event_type" NOT NULL,
	"id" uuid PRIMARY KEY NOT NULL,
	"incident_id" uuid NOT NULL,
	"new_severity" "incident_severity",
	"new_status" "incident_status",
	"note" varchar(2000),
	"occurred_at" timestamp with time zone NOT NULL,
	"organization_id" uuid NOT NULL,
	"previous_severity" "incident_severity",
	"previous_status" "incident_status",
	CONSTRAINT "incident_events_payload_check" CHECK (("incident_events"."event_type" = 'created' and "incident_events"."note" is null and "incident_events"."previous_status" is null and "incident_events"."new_status" is null and "incident_events"."previous_severity" is null and "incident_events"."new_severity" is null and "incident_events"."authorization_request_id" is null) or ("incident_events"."event_type" = 'note_added' and "incident_events"."note" is not null and "incident_events"."previous_status" is null and "incident_events"."new_status" is null and "incident_events"."previous_severity" is null and "incident_events"."new_severity" is null and "incident_events"."authorization_request_id" is null) or ("incident_events"."event_type" = 'status_changed' and "incident_events"."note" is null and "incident_events"."previous_status" is not null and "incident_events"."new_status" is not null and "incident_events"."previous_status" <> "incident_events"."new_status" and "incident_events"."previous_severity" is null and "incident_events"."new_severity" is null and "incident_events"."authorization_request_id" is null) or ("incident_events"."event_type" = 'severity_changed' and "incident_events"."note" is null and "incident_events"."previous_status" is null and "incident_events"."new_status" is null and "incident_events"."previous_severity" is not null and "incident_events"."new_severity" is not null and "incident_events"."previous_severity" <> "incident_events"."new_severity" and "incident_events"."authorization_request_id" is null) or ("incident_events"."event_type" = 'action_linked' and "incident_events"."note" is null and "incident_events"."previous_status" is null and "incident_events"."new_status" is null and "incident_events"."previous_severity" is null and "incident_events"."new_severity" is null and "incident_events"."authorization_request_id" is not null)),
	CONSTRAINT "incident_events_note_check" CHECK ("incident_events"."note" is null or char_length("incident_events"."note") between 1 and 2000)
);
--> statement-breakpoint
CREATE TABLE "incidents" (
	"created_at" timestamp with time zone NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"environment_id" uuid,
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"resolved_at" timestamp with time zone,
	"severity" "incident_severity" NOT NULL,
	"status" "incident_status" NOT NULL,
	"summary" varchar(4000) NOT NULL,
	"title" varchar(160) NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"version" integer NOT NULL,
	CONSTRAINT "incidents_org_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "incidents_version_check" CHECK ("incidents"."version" > 0),
	CONSTRAINT "incidents_resolution_state_check" CHECK (("incidents"."status" = 'resolved' and "incidents"."resolved_at" is not null) or ("incidents"."status" <> 'resolved' and "incidents"."resolved_at" is null)),
	CONSTRAINT "incidents_text_check" CHECK (char_length("incidents"."title") between 3 and 160 and char_length("incidents"."summary") between 1 and 4000)
);
--> statement-breakpoint
CREATE TABLE "telemetry_data_control_keys" (
	"category" "telemetry_metadata_category" NOT NULL,
	"disposition" "telemetry_key_disposition" NOT NULL,
	"environment_id" uuid NOT NULL,
	"normalized_key" varchar(64) NOT NULL,
	"organization_id" uuid NOT NULL,
	CONSTRAINT "telemetry_data_control_keys_organization_id_environment_id_category_disposition_normalized_key_pk" PRIMARY KEY("organization_id","environment_id","category","disposition","normalized_key"),
	CONSTRAINT "telemetry_data_control_keys_normalized_check" CHECK ("telemetry_data_control_keys"."normalized_key" ~ '^[a-z][a-z0-9_]{0,63}$')
);
--> statement-breakpoint
CREATE TABLE "telemetry_data_controls" (
	"approval_context_mode" "telemetry_capture_mode" NOT NULL,
	"environment_id" uuid NOT NULL,
	"external_reference_mode" "telemetry_capture_mode" NOT NULL,
	"organization_id" uuid NOT NULL,
	"result_metadata_mode" "telemetry_capture_mode" NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"updated_by_user_id" uuid NOT NULL,
	"version" integer NOT NULL,
	CONSTRAINT "telemetry_data_controls_organization_id_environment_id_pk" PRIMARY KEY("organization_id","environment_id"),
	CONSTRAINT "telemetry_data_controls_version_check" CHECK ("telemetry_data_controls"."version" > 0),
	CONSTRAINT "telemetry_data_controls_external_reference_mode_check" CHECK ("telemetry_data_controls"."external_reference_mode" in ('reject', 'allow_safe'))
);
--> statement-breakpoint
ALTER TABLE "authorization_requests" ADD CONSTRAINT "authorization_requests_org_id_unique" UNIQUE("organization_id","id");--> statement-breakpoint
ALTER TABLE "incident_action_links" ADD CONSTRAINT "incident_action_links_linked_by_user_id_users_id_fk" FOREIGN KEY ("linked_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_action_links" ADD CONSTRAINT "incident_action_links_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_action_links" ADD CONSTRAINT "incident_action_links_incident_tenant_fk" FOREIGN KEY ("organization_id","incident_id") REFERENCES "public"."incidents"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_action_links" ADD CONSTRAINT "incident_action_links_action_tenant_fk" FOREIGN KEY ("organization_id","authorization_request_id") REFERENCES "public"."authorization_requests"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_events" ADD CONSTRAINT "incident_events_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_events" ADD CONSTRAINT "incident_events_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_events" ADD CONSTRAINT "incident_events_incident_tenant_fk" FOREIGN KEY ("organization_id","incident_id") REFERENCES "public"."incidents"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_events" ADD CONSTRAINT "incident_events_action_tenant_fk" FOREIGN KEY ("organization_id","authorization_request_id") REFERENCES "public"."authorization_requests"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incidents" ADD CONSTRAINT "incidents_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incidents" ADD CONSTRAINT "incidents_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incidents" ADD CONSTRAINT "incidents_environment_tenant_fk" FOREIGN KEY ("organization_id","environment_id") REFERENCES "public"."environments"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "telemetry_data_control_keys" ADD CONSTRAINT "telemetry_data_control_keys_settings_fk" FOREIGN KEY ("organization_id","environment_id") REFERENCES "public"."telemetry_data_controls"("organization_id","environment_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "telemetry_data_controls" ADD CONSTRAINT "telemetry_data_controls_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "telemetry_data_controls" ADD CONSTRAINT "telemetry_data_controls_updated_by_user_id_users_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "telemetry_data_controls" ADD CONSTRAINT "telemetry_data_controls_environment_tenant_fk" FOREIGN KEY ("organization_id","environment_id") REFERENCES "public"."environments"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "incident_action_links_org_action_time_idx" ON "incident_action_links" USING btree ("organization_id","authorization_request_id","linked_at");--> statement-breakpoint
CREATE INDEX "incident_events_org_incident_time_idx" ON "incident_events" USING btree ("organization_id","incident_id","occurred_at","id");--> statement-breakpoint
CREATE INDEX "incidents_org_status_updated_idx" ON "incidents" USING btree ("organization_id","status","updated_at","id");--> statement-breakpoint
CREATE INDEX "incidents_org_severity_updated_idx" ON "incidents" USING btree ("organization_id","severity","updated_at","id");--> statement-breakpoint
CREATE INDEX "authorization_decisions_org_effect_decided_idx" ON "authorization_decisions" USING btree ("organization_id","effect","decided_at","id");--> statement-breakpoint
CREATE INDEX "authorization_decisions_policy_snapshot_gin_idx" ON "authorization_decisions" USING gin ("policy_snapshot" jsonb_path_ops);--> statement-breakpoint
CREATE INDEX "authorization_requests_org_environment_received_idx" ON "authorization_requests" USING btree ("organization_id","environment_id","received_at","id");--> statement-breakpoint
CREATE INDEX "authorization_requests_org_tool_action_received_idx" ON "authorization_requests" USING btree ("organization_id","tool","action","received_at","id");
