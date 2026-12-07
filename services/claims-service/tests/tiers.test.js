'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { approvalTier, approvalStep } = require('../src/tiers');
const { straightThroughDecision } = require('../src/stp');

const cfg = { tier1Max: 100000, tier2Max: 500000 };

test('amount bands', () => {
  assert.equal(approvalTier(100000, cfg).tier, 'TIER_1');
  assert.equal(approvalTier(100001, cfg).tier, 'TIER_2');
  assert.equal(approvalTier(500000, cfg).tier, 'TIER_2');
  assert.equal(approvalTier(500001, cfg).tier, 'TIER_3');
});

test('above ₹5 lakh needs two different approvers', () => {
  assert.equal(approvalStep({ amount: 650000, approverId: 'a1', first: null, cfg }).action, 'FIRST');
  assert.equal(approvalStep({ amount: 650000, approverId: 'a1', first: { by: 'a1' }, cfg }).action, 'DENY');
  assert.equal(approvalStep({ amount: 650000, approverId: 'a2', first: { by: 'a1' }, cfg }).action, 'FINAL');
  assert.equal(approvalStep({ amount: 300000, approverId: 'a1', first: null, cfg }).action, 'FINAL');
});

test('straight-through never applies above tier 1', () => {
  const r = straightThroughDecision({
    claim: { status: 'UNDER_REVIEW', amount: 150000, fraudScore: 5 },
    assessment: { recommendation: 'APPROVE', confidence: 0.99, missingDocuments: [], inputs: { kycStatus: 'VERIFIED' } },
    config: { maxAmount: 200000, minConfidence: 0.85, maxFraudScore: 29, tier1Max: 100000 },
  });
  assert.equal(r.approve, false);
  assert.match(r.reason, /approval tier/);
});
