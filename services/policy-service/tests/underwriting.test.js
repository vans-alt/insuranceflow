'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { underwrite, cityTier } = require('../src/underwriting');

const today = new Date('2026-12-03T00:00:00Z');
const health = { code: 'HEALTH', maxSumInsured: 10000000 };
const life = { code: 'LIFE', maxSumInsured: 100000000 };
const cust = (city, dob) => ({ dob, address: { city }, kyc: { status: 'VERIFIED' } });

test('Customer A: good city, young, modest cover, clean history → approved automatically', () => {
  const r = underwrite({ customer: cust('Pune', '1992-08-15'), product: health, sumInsured: 500000, today });
  assert.equal(r.decision, 'APPROVE');
  assert.equal(r.cityTier, 'LOW');
  assert.equal(r.score, 0);
});

test('older applicant in a high-risk city with large cover → referred, decline suggested', () => {
  const r = underwrite({ customer: cust('Patna', '1966-02-01'), product: life, sumInsured: 90000000, today });
  assert.equal(r.decision, 'REFER');
  assert.equal(r.recommendation, 'DECLINE');
  assert.ok(r.factors.find((f) => f.factor === 'High life cover'));
});

test('rejected claims push an otherwise clean applicant to a human', () => {
  const r = underwrite({ customer: cust('Pune', '1990-01-01'), product: health, sumInsured: 500000, today,
    claims: [{ status: 'REJECTED' }, { status: 'REJECTED' }] });
  assert.equal(r.decision, 'REFER');
  assert.equal(r.recommendation, 'APPROVE');
});

test('never declines automatically; unknown city is medium', () => {
  const r = underwrite({ customer: cust('Nowhere', '1950-01-01'), product: life, sumInsured: 99000000, today,
    claims: [{ status: 'REJECTED' }, { status: 'REJECTED' }], policies: [{ status: 'CANCELLED' }, { status: 'CANCELLED' }] });
  assert.equal(r.decision, 'REFER');
  assert.equal(cityTier('nowhere'), 'UNKNOWN');
  assert.equal(cityTier(' Bengaluru '), 'LOW');
});
