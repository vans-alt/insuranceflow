'use strict';
const { Pool } = require('pg');

const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 10 });

// Idempotent schema migration. One row per logical document (doc_key); every re-render that
// changes content bumps `version` and writes a new blob, older blobs are kept in document_versions.
async function migrate() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS documents (
      id            UUID PRIMARY KEY,
      doc_key       VARCHAR(120) NOT NULL UNIQUE,
      doc_type      VARCHAR(40)  NOT NULL,
      title         VARCHAR(200) NOT NULL,
      visibility    VARCHAR(10)  NOT NULL CHECK (visibility IN ('PUBLIC','PRIVATE')),
      owner_id      VARCHAR(64),
      product_code  VARCHAR(20),
      policy_id     VARCHAR(64),
      policy_number VARCHAR(64),
      claim_id      VARCHAR(64),
      claim_number  VARCHAR(64),
      version       INT          NOT NULL,
      blob_name     TEXT         NOT NULL,
      size_bytes    INT          NOT NULL,
      source_hash   CHAR(64)     NOT NULL,
      created_at    TIMESTAMPTZ  NOT NULL DEFAULT now(),
      updated_at    TIMESTAMPTZ  NOT NULL DEFAULT now(),
      CHECK (visibility = 'PUBLIC' OR owner_id IS NOT NULL)
    );
    CREATE INDEX IF NOT EXISTS idx_documents_owner ON documents(owner_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_documents_policy ON documents(policy_id);
    ALTER TABLE documents ADD COLUMN IF NOT EXISTS category VARCHAR(40);
    ALTER TABLE documents ADD COLUMN IF NOT EXISTS content_type VARCHAR(60) NOT NULL DEFAULT 'application/pdf';
    ALTER TABLE documents ADD COLUMN IF NOT EXISTS original_name VARCHAR(200);
    CREATE INDEX IF NOT EXISTS idx_documents_claim ON documents(claim_id);
    CREATE TABLE IF NOT EXISTS document_versions (
      document_id UUID NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      version     INT  NOT NULL,
      blob_name   TEXT NOT NULL,
      source_hash CHAR(64) NOT NULL,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (document_id, version)
    );
    -- Validation report per uploaded document (ADR-0007): upload-time checks + checks posted by the AI (document.validated).
    CREATE TABLE IF NOT EXISTS document_validations (
      document_id UUID PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
      status      VARCHAR(16) NOT NULL,
      checks      JSONB NOT NULL DEFAULT '[]',
      ai_checked  BOOLEAN NOT NULL DEFAULT false,
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS idx_documents_source_hash ON documents(source_hash);
  `);
}

module.exports = { pool, migrate };
