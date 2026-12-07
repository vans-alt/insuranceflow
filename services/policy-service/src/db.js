'use strict';
const mysql = require('mysql2/promise');

// MySQL 8.4 authenticates with caching_sha2_password. Over a non-TLS connection the driver must fetch the
// server's RSA key, which mysql2 refuses by default. Allowed only when explicitly enabled (local docker network).
// Production: connect over TLS instead (MYSQL_SSL=true) and leave public-key retrieval off.
const pool = mysql.createPool({
  uri: process.env.MYSQL_URL,
  connectionLimit: 10,
  decimalNumbers: true,
  timezone: 'Z',
  allowPublicKeyRetrieval: process.env.MYSQL_ALLOW_PUBLIC_KEY_RETRIEVAL === 'true',
  ...(process.env.MYSQL_SSL === 'true' ? { ssl: { rejectUnauthorized: true } } : {}),
});

const MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS policies (
     id              CHAR(36)      PRIMARY KEY,
     policy_number   VARCHAR(32)   NOT NULL UNIQUE,
     customer_id     VARCHAR(64)   NOT NULL,
     product_code    VARCHAR(16)   NOT NULL,
     quote_id        CHAR(36)      NOT NULL UNIQUE,
     sum_insured     DECIMAL(14,2) NOT NULL,
     premium         DECIMAL(12,2) NOT NULL,
     term_months     INT           NOT NULL,
     status          ENUM('PENDING_PAYMENT','ACTIVE','CANCELLED','EXPIRED') NOT NULL,
     coverage        JSON,
     insured_details JSON,
     start_date      DATE NULL,
     end_date        DATE NULL,
     created_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
     updated_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
     INDEX idx_customer (customer_id),
     INDEX idx_status (status)
   ) ENGINE=InnoDB`,
  `CREATE TABLE IF NOT EXISTS policy_history (
     id          BIGINT AUTO_INCREMENT PRIMARY KEY,
     policy_id   CHAR(36)    NOT NULL,
     from_status VARCHAR(24) NULL,
     to_status   VARCHAR(24) NOT NULL,
     actor       VARCHAR(64) NOT NULL,
     reason      VARCHAR(255) NULL,
     created_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
     INDEX idx_policy (policy_id),
     CONSTRAINT fk_history_policy FOREIGN KEY (policy_id) REFERENCES policies(id)
   ) ENGINE=InnoDB`,
  // Underwriting (ADR-0006): new states + the decision record. MODIFY is idempotent.
  `ALTER TABLE policies MODIFY status ENUM('PENDING_UNDERWRITING','PENDING_PAYMENT','ACTIVE','CANCELLED','EXPIRED','DECLINED') NOT NULL`,
  `CREATE TABLE IF NOT EXISTS policy_underwriting (
     policy_id      CHAR(36)     PRIMARY KEY,
     decision       VARCHAR(16)  NOT NULL,
     recommendation VARCHAR(16)  NOT NULL,
     score          INT          NOT NULL,
     risk_level     VARCHAR(8)   NOT NULL,
     city_tier      VARCHAR(8)   NOT NULL,
     factors        JSON         NOT NULL,
     summary        VARCHAR(400) NOT NULL,
     decided_by     VARCHAR(64)  NULL,
     decided_at     TIMESTAMP    NULL,
     note           VARCHAR(400) NULL,
     created_at     TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
     CONSTRAINT fk_uw_policy FOREIGN KEY (policy_id) REFERENCES policies(id)
   ) ENGINE=InnoDB`,
];

async function migrate() {
  for (const sql of MIGRATIONS) await pool.query(sql);
}

module.exports = { pool, migrate };
