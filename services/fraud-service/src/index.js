'use strict';
/**
 * fraud-service — graph-based fraud detection on claims.
 * DB: Neo4j — fraud rings are relationship problems (shared phones, devices, garages, hospitals).
 *   (:Customer)-[:OWNS]->(:Policy)<-[:AGAINST]-(:Claim)<-[:FILED]-(:Customer)
 *   (:Customer)-[:HAS_PHONE]->(:Phone)
 * Consumes: claim.filed, customer.updated
 * Publishes: fraud.scored
 */
const neo4j = require('neo4j-driver');
const { createService, EventBus, authenticate, authorize, asyncHandler, AppError, retry, ROLES } = require('@insure/common');
const { evaluate } = require('./rules');

const { app, logger, start } = createService('fraud-service');
const bus = new EventBus('fraud-service', logger);
const driver = neo4j.driver(
  process.env.NEO4J_URL,
  neo4j.auth.basic(process.env.NEO4J_USER || 'neo4j', process.env.NEO4J_PASSWORD),
  { disableLosslessIntegers: true },
);
const run = async (cypher, params = {}) => (await driver.executeQuery(cypher, params, { database: 'neo4j' })).records;

app.use('/fraud', authenticate, authorize(ROLES.ADMIN)); // fraud signals are admin-only

app.get('/fraud/claims/:claimId', asyncHandler(async (req, res) => {
  const [rec] = await run(
    `MATCH (cl:Claim {id: $id})<-[:FILED]-(c:Customer)
     RETURN cl { .id, .number, .amount, .type, .fraudScore, .fraudFlags, .fraudReasons, .riskBand } AS claim, c.id AS customerId`,
    { id: req.params.claimId },
  );
  if (!rec) throw new AppError(404, 'No fraud assessment for this claim yet', 'NOT_FOUND');
  res.json({ ...rec.get('claim'), customerId: rec.get('customerId') });
}));

app.get('/fraud/customers/:id/network', asyncHandler(async (req, res) => {
  const records = await run(
    `MATCH path = (c:Customer {id: $id})-[*1..3]-(n)
     WITH path LIMIT 150
     UNWIND relationships(path) AS r
     WITH DISTINCT r
     RETURN startNode(r) AS a, type(r) AS rel, endNode(r) AS b`,
    { id: req.params.id },
  );
  const nodes = new Map();
  const links = [];
  for (const rec of records) {
    for (const n of [rec.get('a'), rec.get('b')]) {
      const key = n.properties.id || n.properties.number;
      nodes.set(key, { id: key, label: n.labels[0], ...n.properties });
    }
    links.push({ source: rec.get('a').properties.id || rec.get('a').properties.number, target: rec.get('b').properties.id || rec.get('b').properties.number, type: rec.get('rel') });
  }
  res.json({ nodes: [...nodes.values()], links });
}));

async function onClaimFiled(d) {
  await run(
    `MERGE (c:Customer {id: $customerId})
     MERGE (p:Policy {id: $policyId}) ON CREATE SET p.number = $policyNumber, p.startDate = date($policyStartDate), p.sumInsured = $sumInsured
     MERGE (c)-[:OWNS]->(p)
     MERGE (cl:Claim {id: $claimId})
       SET cl.number = $claimNumber, cl.amount = $amount, cl.type = $claimType,
           cl.incidentDate = date($incidentDate), cl.filedAt = datetime($filedAt)
     MERGE (c)-[:FILED]->(cl)
     MERGE (cl)-[:AGAINST]->(p)`,
    d,
  );
  const [signals] = await run(
    `MATCH (c:Customer {id: $customerId})
     OPTIONAL MATCH (c)-[:FILED]->(recent:Claim) WHERE recent.filedAt >= datetime() - duration('P90D')
     WITH c, count(recent) AS recentClaimCount
     OPTIONAL MATCH (c)-[:HAS_PHONE]->(:Phone)<-[:HAS_PHONE]-(other:Customer)-[:FILED]->(:Claim) WHERE other <> c
     RETURN recentClaimCount, count(DISTINCT other) AS linkedCustomersWithClaims`,
    { customerId: d.customerId },
  );
  const daysSincePolicyStart = Math.floor((new Date(d.incidentDate) - new Date(d.policyStartDate)) / 86_400_000);
  const result = evaluate({
    recentClaimCount: signals.get('recentClaimCount'),
    linkedCustomersWithClaims: signals.get('linkedCustomersWithClaims'),
    claimToSumInsured: d.amount / d.sumInsured,
    daysSincePolicyStart,
    amount: d.amount,
  });
  await run(
    `MATCH (cl:Claim {id: $claimId}) SET cl.fraudScore = $score, cl.fraudFlags = $flags, cl.fraudReasons = $reasons, cl.riskBand = $riskBand`,
    { claimId: d.claimId, ...result },
  );
  return result;
}

async function onEvent(evt) {
  if (evt.type === 'claim.filed') {
    const result = await onClaimFiled(evt.data);
    bus.publish('fraud.scored', { claimId: evt.data.claimId, ...result }, { correlationId: evt.correlationId });
  } else if (evt.type === 'customer.updated' && evt.data.phone) {
    await run(
      `MERGE (c:Customer {id: $customerId})
       WITH c OPTIONAL MATCH (c)-[old:HAS_PHONE]->() DELETE old
       WITH c MERGE (ph:Phone {number: $phone}) MERGE (c)-[:HAS_PHONE]->(ph)`,
      evt.data,
    );
  }
}

(async () => {
  await retry(() => driver.verifyConnectivity(), { logger, label: 'neo4j' });
  for (const c of [
    'CREATE CONSTRAINT customer_id IF NOT EXISTS FOR (n:Customer) REQUIRE n.id IS UNIQUE',
    'CREATE CONSTRAINT claim_id IF NOT EXISTS FOR (n:Claim) REQUIRE n.id IS UNIQUE',
    'CREATE CONSTRAINT policy_id IF NOT EXISTS FOR (n:Policy) REQUIRE n.id IS UNIQUE',
    'CREATE CONSTRAINT phone_number IF NOT EXISTS FOR (n:Phone) REQUIRE n.number IS UNIQUE',
  ]) await run(c);
  await bus.connect();
  await bus.subscribe(['claim.filed', 'customer.updated'], onEvent);
  start(Number(process.env.PORT) || 4008);
})().catch((err) => {
  logger.error('fatal startup error', { error: err.message });
  process.exit(1);
});
