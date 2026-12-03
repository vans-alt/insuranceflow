'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { PRODUCTS } = require('../src/products');
const { calculatePremium } = require('../src/premium');

test('health: young non-smoker, 1 year, 5L', () => {
  const r = calculatePremium(PRODUCTS.HEALTH, { sumInsured: 500_000, termMonths: 12, applicant: { age: 30 } });
  assert.equal(r.netPremium, 6000); // 500 × 12
  assert.equal(r.tax, 1080);
  assert.equal(r.totalPremium, 7080);
  assert.deepEqual(r.factors, []);
});

test('health: smoker + age band + condition + 3-year discount compound', () => {
  const r = calculatePremium(PRODUCTS.HEALTH, {
    sumInsured: 500_000, termMonths: 36, applicant: { age: 50, smoker: true, preExistingConditions: ['diabetes'] },
  });
  // 6000 × 3 × 1.8 × 1.25 × 1.15 × 0.9
  assert.equal(r.netPremium, 41917.5);
  assert.equal(r.factors.length, 4);
});

test('motor: vehicle age and NCB applied', () => {
  const r = calculatePremium(
    PRODUCTS.MOTOR,
    { sumInsured: 800_000, termMonths: 12, vehicle: { year: 2022, registrationNumber: 'KA01AB1234', noClaimBonusPercent: 20 } },
    new Date('2026-06-01'),
  );
  // 800 × 22 × 1.2 × 0.8
  assert.equal(r.netPremium, 16896);
});

test('rejects sum insured out of range', () => {
  assert.throws(() => calculatePremium(PRODUCTS.HEALTH, { sumInsured: 1000, termMonths: 12, applicant: { age: 30 } }), /sumInsured/);
});

test('rejects age outside product limits', () => {
  assert.throws(() => calculatePremium(PRODUCTS.LIFE, { sumInsured: 5_000_000, termMonths: 240, applicant: { age: 70 } }), /age/);
});

test('travel requires a known destination', () => {
  assert.throws(() => calculatePremium(PRODUCTS.TRAVEL, { sumInsured: 100_000, termMonths: 1, applicant: { age: 30 }, destination: 'MARS' }), /destination/);
});
