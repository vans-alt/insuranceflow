'use strict';
/**
 * Cassandra data model — query-first design (one table per access pattern):
 *   claims_by_id        → GET /claims/:id
 *   claims_by_customer  → GET /claims (client)          partition = customer
 *   claims_by_status    → GET /claims?status= (admin)   partition = status (work queues)
 *   claim_events        → claim timeline / audit         append-only, time-ordered
 */
const cassandra = require('cassandra-driver');
const { retry } = require('@insure/common');

const KS = process.env.CASSANDRA_KEYSPACE || 'claims_ks';
const opts = {
  contactPoints: (process.env.CASSANDRA_CONTACT_POINTS || 'cassandra').split(','),
  localDataCenter: process.env.CASSANDRA_DC || 'datacenter1',
};

const SCHEMA = [
  `CREATE KEYSPACE IF NOT EXISTS ${KS} WITH replication = {'class': 'SimpleStrategy', 'replication_factor': 1}`,
  `CREATE TABLE IF NOT EXISTS ${KS}.claims_by_id (
     claim_id text PRIMARY KEY, claim_number text, customer_id text, policy_id text, policy_number text,
     claim_type text, amount decimal, approved_amount decimal, incident_date text, description text,
     status text, fraud_score int, fraud_flags list<text>, decision_note text,
     created_at timestamp, updated_at timestamp)`,
  `CREATE TABLE IF NOT EXISTS ${KS}.claims_by_customer (
     customer_id text, created_at timestamp, claim_id text, claim_number text, claim_type text, status text, amount decimal,
     PRIMARY KEY ((customer_id), created_at, claim_id)) WITH CLUSTERING ORDER BY (created_at DESC, claim_id ASC)`,
  `CREATE TABLE IF NOT EXISTS ${KS}.claims_by_status (
     status text, created_at timestamp, claim_id text, claim_number text, customer_id text, claim_type text,
     amount decimal, fraud_score int,
     PRIMARY KEY ((status), created_at, claim_id)) WITH CLUSTERING ORDER BY (created_at DESC, claim_id ASC)`,
  `CREATE TABLE IF NOT EXISTS ${KS}.claim_events (
     claim_id text, event_time timeuuid, event_type text, actor text, detail text,
     PRIMARY KEY ((claim_id), event_time)) WITH CLUSTERING ORDER BY (event_time ASC)`,
];

// Columns added after the first release. Cassandra 4.1 has no "ADD IF NOT EXISTS", so a
// "conflicts with an existing column" error simply means the migration already ran.
const MIGRATIONS = [
  `ALTER TABLE ${KS}.claims_by_id ADD (ai_recommendation text, ai_confidence double, ai_suggested_amount decimal,
     ai_summary text, ai_assessment text, ai_missing_documents list<text>, ai_questions list<text>, ai_assessed_at timestamp)`,
  `ALTER TABLE ${KS}.claims_by_id ADD (first_approved_by text, first_approved_at timestamp, first_approved_amount decimal, first_approval_note text)`,
];

async function connect(logger) {
  const bootstrap = await retry(async () => {
    const c = new cassandra.Client(opts);
    await c.connect();
    return c;
  }, { logger, label: 'cassandra', retries: 60, delayMs: 3000 });
  for (const cql of SCHEMA) await bootstrap.execute(cql);
  for (const cql of MIGRATIONS) {
    try {
      await bootstrap.execute(cql);
    } catch (err) {
      if (!/conflicts with an existing column|already exists/i.test(err.message)) throw err;
    }
  }
  await bootstrap.shutdown();
  const client = new cassandra.Client({ ...opts, keyspace: KS });
  await client.connect();
  return client;
}

const num = (v) => (v == null ? null : typeof v === 'number' ? v : Number(v.toString()));

module.exports = { connect, num, cassandra };
