'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { evaluate } = require('../src/rules');

const base = { recentClaimCount: 1, claimToSumInsured: 0.1, daysSincePolicyStart: 200, linkedCustomersWithClaims: 0, amount: 23_450 };

test('clean claim scores LOW with no flags', () => {
  const r = evaluate(base);
  assert.equal(r.score, 0);
  assert.equal(r.riskBand, 'LOW');
  assert.deepEqual(r.flags, []);
});

test('early, high-ratio claim is HIGH risk and explainable', () => {
  const r = evaluate({ ...base, claimToSumInsured: 0.9, daysSincePolicyStart: 10 });
  assert.equal(r.score, 50);
  assert.deepEqual(r.flags, ['HIGH_CLAIM_RATIO', 'EARLY_CLAIM']);
  assert.equal(r.reasons.length, 2);
});

test('score is capped at 100', () => {
  const r = evaluate({ recentClaimCount: 5, claimToSumInsured: 1, daysSincePolicyStart: 1, linkedCustomersWithClaims: 2, amount: 500_000 });
  assert.equal(r.score, 100);
  assert.equal(r.riskBand, 'HIGH');
});
