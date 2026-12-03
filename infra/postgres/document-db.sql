-- document-service's database. Idempotent: run by the one-shot `document-db-init` compose service on every
-- `up`, so it works for fresh AND existing volumes (init.sql only runs on an empty volume and stays untouched).
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'document_user') THEN
    CREATE USER document_user WITH PASSWORD 'document_pass';
  END IF;
END $$;
SELECT 'CREATE DATABASE document_db OWNER document_user'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'document_db')\gexec
REVOKE ALL ON DATABASE document_db FROM PUBLIC;
