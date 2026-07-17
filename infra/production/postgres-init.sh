#!/bin/sh
set -eu

psql --no-psqlrc --username "${POSTGRES_USER}" --dbname "${POSTGRES_DB}" \
  --set ON_ERROR_STOP=1 --set "database_name=${POSTGRES_DB}" \
  --file /bastion-bootstrap/roles.sql
psql --no-psqlrc --username "${POSTGRES_USER}" --dbname "${POSTGRES_DB}" \
  --set ON_ERROR_STOP=1 \
  --set "migration_password=${MIGRATION_DATABASE_PASSWORD}" \
  --set "runtime_password=${RUNTIME_DATABASE_PASSWORD}" <<'SQL'
ALTER ROLE bastion_migrator LOGIN PASSWORD :'migration_password';
ALTER ROLE bastion_runtime LOGIN PASSWORD :'runtime_password';
SQL
