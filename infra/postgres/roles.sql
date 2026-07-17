\if :{?database_name}
\else
  \echo 'database_name psql variable is required'
  \quit 1
\endif

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'bastion_migrator') THEN
    CREATE ROLE bastion_migrator NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'bastion_runtime') THEN
    CREATE ROLE bastion_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'bastion_readonly') THEN
    CREATE ROLE bastion_readonly NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
  END IF;
END
$$;

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT CONNECT ON DATABASE :"database_name" TO bastion_migrator, bastion_runtime, bastion_readonly;
GRANT CREATE ON DATABASE :"database_name" TO bastion_migrator;
GRANT USAGE ON SCHEMA public TO bastion_runtime, bastion_readonly;
GRANT USAGE, CREATE ON SCHEMA public TO bastion_migrator;

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO bastion_runtime;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO bastion_runtime;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO bastion_readonly;

ALTER DEFAULT PRIVILEGES FOR ROLE bastion_migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO bastion_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE bastion_migrator IN SCHEMA public
  GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO bastion_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE bastion_migrator IN SCHEMA public
  GRANT SELECT ON TABLES TO bastion_readonly;
