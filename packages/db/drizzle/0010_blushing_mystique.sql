CREATE TYPE "public"."human_auth_rate_scope" AS ENUM('login_account', 'login_network', 'mfa_challenge', 'recovery_code', 'forgot_password_account', 'forgot_password_network', 'password_reset', 'verification_resend', 'invitation_manage', 'invitation_accept');--> statement-breakpoint
CREATE TYPE "public"."human_authentication_method" AS ENUM('development', 'password', 'password_mfa', 'password_recovery');--> statement-breakpoint
CREATE TYPE "public"."human_invitation_source" AS ENUM('bootstrap', 'member');--> statement-breakpoint
CREATE TYPE "public"."human_pre_auth_challenge_type" AS ENUM('mfa_login', 'invitation_exchange', 'password_reset_exchange', 'verification_exchange');--> statement-breakpoint
CREATE TYPE "public"."human_session_revocation_reason" AS ENUM('logout', 'user_revoked', 'revoke_all', 'password_reset', 'password_change', 'mfa_change', 'account_disabled', 'membership_disabled', 'rotation');--> statement-breakpoint
ALTER TYPE "public"."organization_status" ADD VALUE 'pending' BEFORE 'active';--> statement-breakpoint
ALTER TYPE "public"."user_status" ADD VALUE 'pending_verification' BEFORE 'active';--> statement-breakpoint
CREATE TABLE "email_verification_tokens" (
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"id" uuid PRIMARY KEY NOT NULL,
	"revoked_at" timestamp with time zone,
	"token_verifier" "bytea" NOT NULL,
	"user_id" uuid NOT NULL,
	CONSTRAINT "email_verification_tokens_verifier_length_check" CHECK (octet_length("email_verification_tokens"."token_verifier") = 32),
	CONSTRAINT "email_verification_tokens_expiry_check" CHECK ("email_verification_tokens"."expires_at" > "email_verification_tokens"."created_at"),
	CONSTRAINT "email_verification_tokens_terminal_state_check" CHECK (not ("email_verification_tokens"."consumed_at" is not null and "email_verification_tokens"."revoked_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "human_authentication_rate_limits" (
	"key_digest" "bytea" NOT NULL,
	"request_count" smallint NOT NULL,
	"scope" "human_auth_rate_scope" NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"window_started_at" timestamp with time zone NOT NULL,
	CONSTRAINT "human_authentication_rate_limits_scope_key_digest_pk" PRIMARY KEY("scope","key_digest"),
	CONSTRAINT "human_authentication_rate_limits_digest_length_check" CHECK (octet_length("human_authentication_rate_limits"."key_digest") = 32),
	CONSTRAINT "human_authentication_rate_limits_count_check" CHECK ("human_authentication_rate_limits"."request_count" between 1 and 1000)
);
--> statement-breakpoint
CREATE TABLE "human_mfa_credentials" (
	"authentication_tag" "bytea" NOT NULL,
	"confirmed_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"encrypted_secret" "bytea" NOT NULL,
	"envelope_version" smallint NOT NULL,
	"key_id" varchar(32) NOT NULL,
	"last_accepted_step" bigint,
	"nonce" "bytea" NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"user_id" uuid PRIMARY KEY NOT NULL,
	CONSTRAINT "human_mfa_credentials_envelope_version_check" CHECK ("human_mfa_credentials"."envelope_version" = 1),
	CONSTRAINT "human_mfa_credentials_nonce_length_check" CHECK (octet_length("human_mfa_credentials"."nonce") = 12),
	CONSTRAINT "human_mfa_credentials_tag_length_check" CHECK (octet_length("human_mfa_credentials"."authentication_tag") = 16),
	CONSTRAINT "human_mfa_credentials_secret_length_check" CHECK (octet_length("human_mfa_credentials"."encrypted_secret") between 20 and 128),
	CONSTRAINT "human_mfa_credentials_key_id_check" CHECK ("human_mfa_credentials"."key_id" ~ '^[a-z][a-z0-9_-]{0,31}$')
);
--> statement-breakpoint
CREATE TABLE "human_mfa_recovery_codes" (
	"batch_id" uuid NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"id" uuid PRIMARY KEY NOT NULL,
	"revoked_at" timestamp with time zone,
	"verifier" "bytea" NOT NULL,
	"user_id" uuid NOT NULL,
	CONSTRAINT "human_mfa_recovery_codes_user_verifier_unique" UNIQUE("user_id","verifier"),
	CONSTRAINT "human_mfa_recovery_codes_verifier_length_check" CHECK (octet_length("human_mfa_recovery_codes"."verifier") = 32),
	CONSTRAINT "human_mfa_recovery_codes_terminal_state_check" CHECK (not ("human_mfa_recovery_codes"."consumed_at" is not null and "human_mfa_recovery_codes"."revoked_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "human_password_credentials" (
	"changed_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"password_hash" varchar(512) NOT NULL,
	"user_id" uuid PRIMARY KEY NOT NULL,
	CONSTRAINT "human_password_credentials_hash_check" CHECK (char_length("human_password_credentials"."password_hash") between 80 and 512 and "human_password_credentials"."password_hash" like '$argon2id$%')
);
--> statement-breakpoint
CREATE TABLE "human_pre_authentication_challenges" (
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"failure_count" smallint NOT NULL,
	"id" uuid PRIMARY KEY NOT NULL,
	"invitation_id" uuid,
	"revoked_at" timestamp with time zone,
	"token_verifier" "bytea" NOT NULL,
	"type" "human_pre_auth_challenge_type" NOT NULL,
	"user_id" uuid,
	CONSTRAINT "human_pre_authentication_challenges_subject_check" CHECK (("human_pre_authentication_challenges"."type" = 'invitation_exchange' and "human_pre_authentication_challenges"."invitation_id" is not null and "human_pre_authentication_challenges"."user_id" is null) or ("human_pre_authentication_challenges"."type" <> 'invitation_exchange' and "human_pre_authentication_challenges"."user_id" is not null and "human_pre_authentication_challenges"."invitation_id" is null)),
	CONSTRAINT "human_pre_authentication_challenges_verifier_length_check" CHECK (octet_length("human_pre_authentication_challenges"."token_verifier") = 32),
	CONSTRAINT "human_pre_authentication_challenges_terminal_state_check" CHECK (not ("human_pre_authentication_challenges"."consumed_at" is not null and "human_pre_authentication_challenges"."revoked_at" is not null)),
	CONSTRAINT "human_pre_authentication_challenges_failure_count_check" CHECK ("human_pre_authentication_challenges"."failure_count" between 0 and 20),
	CONSTRAINT "human_pre_authentication_challenges_expiry_check" CHECK ("human_pre_authentication_challenges"."expires_at" > "human_pre_authentication_challenges"."created_at")
);
--> statement-breakpoint
CREATE TABLE "organization_invitations" (
	"accepted_at" timestamp with time zone,
	"accepted_by_user_id" uuid,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"id" uuid PRIMARY KEY NOT NULL,
	"invited_by_user_id" uuid,
	"normalized_email" varchar(320) NOT NULL,
	"organization_id" uuid NOT NULL,
	"revoked_at" timestamp with time zone,
	"role" "membership_role" NOT NULL,
	"source" "human_invitation_source" NOT NULL,
	"token_verifier" "bytea" NOT NULL,
	"token_version" integer NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "organization_invitations_org_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "organization_invitations_email_check" CHECK ("organization_invitations"."normalized_email" = lower(btrim("organization_invitations"."normalized_email"))),
	CONSTRAINT "organization_invitations_source_check" CHECK (("organization_invitations"."source" = 'bootstrap' and "organization_invitations"."invited_by_user_id" is null and "organization_invitations"."role" = 'owner') or ("organization_invitations"."source" = 'member' and "organization_invitations"."invited_by_user_id" is not null)),
	CONSTRAINT "organization_invitations_acceptance_check" CHECK (("organization_invitations"."accepted_at" is null and "organization_invitations"."accepted_by_user_id" is null) or ("organization_invitations"."accepted_at" is not null and "organization_invitations"."accepted_by_user_id" is not null)),
	CONSTRAINT "organization_invitations_terminal_state_check" CHECK (not ("organization_invitations"."accepted_at" is not null and "organization_invitations"."revoked_at" is not null)),
	CONSTRAINT "organization_invitations_verifier_length_check" CHECK (octet_length("organization_invitations"."token_verifier") = 32),
	CONSTRAINT "organization_invitations_expiry_check" CHECK ("organization_invitations"."expires_at" > "organization_invitations"."created_at"),
	CONSTRAINT "organization_invitations_version_check" CHECK ("organization_invitations"."token_version" > 0)
);
--> statement-breakpoint
CREATE TABLE "password_reset_tokens" (
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"id" uuid PRIMARY KEY NOT NULL,
	"revoked_at" timestamp with time zone,
	"token_verifier" "bytea" NOT NULL,
	"user_id" uuid NOT NULL,
	CONSTRAINT "password_reset_tokens_verifier_length_check" CHECK (octet_length("password_reset_tokens"."token_verifier") = 32),
	CONSTRAINT "password_reset_tokens_expiry_check" CHECK ("password_reset_tokens"."expires_at" > "password_reset_tokens"."created_at"),
	CONSTRAINT "password_reset_tokens_terminal_state_check" CHECK (not ("password_reset_tokens"."consumed_at" is not null and "password_reset_tokens"."revoked_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "user_sessions" ADD COLUMN "authenticated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "user_sessions" ADD COLUMN "authentication_method" "human_authentication_method";--> statement-breakpoint
ALTER TABLE "user_sessions" ADD COLUMN "client_label" varchar(80);--> statement-breakpoint
ALTER TABLE "user_sessions" ADD COLUMN "idle_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "user_sessions" ADD COLUMN "mfa_verified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "user_sessions" ADD COLUMN "revoked_reason" "human_session_revocation_reason";--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "display_email" varchar(320);--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "email_verified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "security_updated_at" timestamp with time zone;--> statement-breakpoint
UPDATE "user_sessions" SET "authenticated_at" = "created_at", "authentication_method" = 'development', "client_label" = 'Legacy development session', "idle_expires_at" = "expires_at";--> statement-breakpoint
UPDATE "user_sessions" SET "revoked_reason" = 'user_revoked' WHERE "revoked_at" IS NOT NULL AND "revoked_reason" IS NULL;--> statement-breakpoint
ALTER TABLE "user_sessions" ALTER COLUMN "authenticated_at" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "user_sessions" ALTER COLUMN "authentication_method" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "user_sessions" ALTER COLUMN "client_label" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "user_sessions" ALTER COLUMN "idle_expires_at" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "email_verification_tokens" ADD CONSTRAINT "email_verification_tokens_user_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "human_mfa_credentials" ADD CONSTRAINT "human_mfa_credentials_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "human_mfa_recovery_codes" ADD CONSTRAINT "human_mfa_recovery_codes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "human_password_credentials" ADD CONSTRAINT "human_password_credentials_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "human_pre_authentication_challenges" ADD CONSTRAINT "human_pre_authentication_challenges_invitation_id_organization_invitations_id_fk" FOREIGN KEY ("invitation_id") REFERENCES "public"."organization_invitations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "human_pre_authentication_challenges" ADD CONSTRAINT "human_pre_authentication_challenges_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_invitations" ADD CONSTRAINT "organization_invitations_accepted_by_user_id_users_id_fk" FOREIGN KEY ("accepted_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_invitations" ADD CONSTRAINT "organization_invitations_invited_by_user_id_users_id_fk" FOREIGN KEY ("invited_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_invitations" ADD CONSTRAINT "organization_invitations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_invitations" ADD CONSTRAINT "organization_invitations_accepted_membership_fk" FOREIGN KEY ("organization_id","accepted_by_user_id") REFERENCES "public"."organization_memberships"("organization_id","user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "password_reset_tokens" ADD CONSTRAINT "password_reset_tokens_user_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "email_verification_tokens_verifier_unique" ON "email_verification_tokens" USING btree ("token_verifier");--> statement-breakpoint
CREATE INDEX "email_verification_tokens_user_state_idx" ON "email_verification_tokens" USING btree ("user_id","consumed_at","revoked_at");--> statement-breakpoint
CREATE INDEX "human_mfa_recovery_codes_user_batch_idx" ON "human_mfa_recovery_codes" USING btree ("user_id","batch_id");--> statement-breakpoint
CREATE UNIQUE INDEX "human_pre_authentication_challenges_verifier_unique" ON "human_pre_authentication_challenges" USING btree ("token_verifier");--> statement-breakpoint
CREATE INDEX "human_pre_authentication_challenges_user_state_idx" ON "human_pre_authentication_challenges" USING btree ("user_id","type","consumed_at","revoked_at");--> statement-breakpoint
CREATE UNIQUE INDEX "organization_invitations_verifier_unique" ON "organization_invitations" USING btree ("token_verifier");--> statement-breakpoint
CREATE UNIQUE INDEX "organization_invitations_one_pending_email_unique" ON "organization_invitations" USING btree ("organization_id","normalized_email") WHERE "organization_invitations"."accepted_at" is null and "organization_invitations"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "organization_invitations_org_state_idx" ON "organization_invitations" USING btree ("organization_id","accepted_at","revoked_at","expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "password_reset_tokens_verifier_unique" ON "password_reset_tokens" USING btree ("token_verifier");--> statement-breakpoint
CREATE INDEX "password_reset_tokens_user_state_idx" ON "password_reset_tokens" USING btree ("user_id","consumed_at","revoked_at");--> statement-breakpoint
ALTER TABLE "user_sessions" ADD CONSTRAINT "user_sessions_revocation_state_check" CHECK (("user_sessions"."revoked_at" is null and "user_sessions"."revoked_reason" is null) or ("user_sessions"."revoked_at" is not null and "user_sessions"."revoked_reason" is not null));--> statement-breakpoint
ALTER TABLE "user_sessions" ADD CONSTRAINT "user_sessions_time_check" CHECK ("user_sessions"."expires_at" > "user_sessions"."created_at" and "user_sessions"."idle_expires_at" > "user_sessions"."created_at" and "user_sessions"."authenticated_at" >= "user_sessions"."created_at");--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_display_email_check" CHECK ("users"."display_email" is null or "users"."display_email" = btrim("users"."display_email"));--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_local_password_state_check" CHECK ("users"."identity_provider" <> 'local_password' or ("users"."display_email" is not null and "users"."security_updated_at" is not null));
