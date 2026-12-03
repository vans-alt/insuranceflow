'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { straightThroughDecision, stpConfig } = require('../src/stp');

const config = { maxAmount: 25000, minConfidence: 0.85, maxFraudScore: 29 };
const claim = { status: 'UNDER_REVIEW', amount: 18000, fraudScore: 5 };
const good = { recommendation: 'APPROVE', confidence: 0.92, suggestedAmount: 17500, missingDocuments: [], inputs: { kycStatus: 'VERIFIED' } };

test('small, clean, confident claim is auto-approved at the suggested amount', () => {
  const d = straightThroughDecision({ claim, assessment: good, config });
  assert.equal(d.approve, true);
  assert.equal(d.amount, 17500);
});

test('never auto-approves when any condition fails', () => {
  const cases = [
    [{ ...config, maxAmount: 0 }, claim, good, 'off'],
    [config, { ...claim, status: 'SUBMITTED' }, good, 'SUBMITTED'],
    [config, claim, { ...good, recommendation: 'REVIEW' }, 'REVIEW'],
    [config, claim, { ...good, confidence: 0.6 }, 'confidence'],
    [config, { ...claim, fraudScore: null }, good, 'fraud score not available'],
    [config, { ...claim, fraudScore: 45 }, good, 'too high'],
    [config, claim, { ...good, missingDocuments: ['Police FIR'] }, 'documents missing'],
    [config, claim, { ...good, inputs: { kycStatus: 'PENDING' } }, 'KYC'],
    [config, { ...claim, amount: 90000 }, { ...good, suggestedAmount: 90000 }, 'above auto-approve limit'],
  ];
  for (const [cfg, c, a, why] of cases) {
    const d = straightThroughDecision({ claim: c, assessment: a, config: cfg });
    assert.equal(d.approve, false, why);
    assert.match(d.reason, new RegExp(why));
  }
});

test('a REJECT recommendation is never executed automatically', () => {
  const d = straightThroughDecision({ claim, assessment: { ...good, recommendation: 'REJECT' }, config });
  assert.equal(d.approve, false);
});

test('suggested amount can never exceed the claimed amount', () => {
  const d = straightThroughDecision({ claim, assessment: { ...good, suggestedAmount: 999999 }, config });
  assert.equal(d.amount, 18000);
});

test('config is off unless AUTO_APPROVE_MAX_AMOUNT is set', () => {
  assert.equal(stpConfig({}).maxAmount, 0);
  assert.equal(stpConfig({ AUTO_APPROVE_MAX_AMOUNT: '25000' }).maxAmount, 25000);
});
