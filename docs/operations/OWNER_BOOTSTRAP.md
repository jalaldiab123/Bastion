# Owner bootstrap

Use this procedure only for the first production owner of a new Bastion organization.

1. Confirm migration `0010` is applied with the one-off migration identity.
2. Configure password authentication, the MFA keyring, rate-limit HMAC key, authenticated TLS SMTP,
   public origins, and `MIGRATION_DATABASE_URL`.
3. Run `pnpm auth:bootstrap-owner --email owner@example.com --organization "Example Firm"`.
4. Confirm only the destination and safe organization identifier are reported. The token must
   never appear in terminal output or logs.
5. Ask the owner to open the delivered invitation and establish the account before its expiry.
6. Verify the organization becomes active with one owner and one sandbox environment.

Repeating bootstrap rotates a still-pending bootstrap invitation or fails safely. Never copy a
token from PostgreSQL, disable TLS verification, or use runtime database credentials for this
procedure.
