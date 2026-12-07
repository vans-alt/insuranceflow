'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { checkCoverage } = require('../src/coverage');

const today = new Date('2026-12-03T00:00:00Z');
const health = { status: 'ACTIVE', productCode: 'HEALTH', sumInsured: 500000, startDate: '2026-12-03', endDate: '2027-12-02' };
const code = (r, c) => r.checks.find((x) => x.code === c);

test('accident on day one is covered', () => {
  const r = checkCoverage({ policy: health, claimType: 'HOSPITALISATION', incidentDate: '2026-12-03', amount: 21800, cause: 'ACCIDENT', today });
  assert.equal(r.verdict, 'COVERED');
  assert.equal(r.maxPayable, 21800);
});

test('illness inside 30 days is not covered (waiting period)', () => {
  const r = checkCoverage({ policy: health, claimType: 'HOSPITALISATION', incidentDate: '2026-12-03', amount: 48000, cause: 'ILLNESS', today });
  assert.equal(r.verdict, 'NOT_COVERED');
  assert.equal(code(r, 'WAITING_INITIAL').status, 'FAIL');
  assert.equal(code(r, 'WAITING_INITIAL').clause, 'Waiting periods');
});

test('specific illness and pre-existing waiting periods', () => {
  const old = { ...health, startDate: '2025-06-01', endDate: '2027-05-31' };
  const r = checkCoverage({ policy: old, claimType: 'HOSPITALISATION', incidentDate: '2026-12-01', amount: 60000, cause: 'ILLNESS', condition: 'Cataract surgery left eye', preExisting: true, today });
  assert.equal(code(r, 'WAITING_SPECIFIC').status, 'FAIL');
  assert.equal(code(r, 'WAITING_PED').status, 'FAIL');
  assert.equal(code(r, 'WAITING_INITIAL').status, 'PASS');
});

test('cover left after earlier claims', () => {
  const r = checkCoverage({ policy: health, claimType: 'HOSPITALISATION', incidentDate: '2026-12-03', amount: 300000, cause: 'ACCIDENT', today,
    priorClaims: [{ status: 'PAID', amount: 300000, approvedAmount: 250000 }, { status: 'REJECTED', amount: 90000 }] });
  assert.equal(r.verdict, 'PARTLY_COVERED');
  assert.equal(r.remainingCover, 250000);
  assert.equal(r.maxPayable, 250000);
});

test('inactive policy, wrong claim type, future and out-of-period dates fail', () => {
  assert.equal(code(checkCoverage({ policy: { ...health, status: 'PENDING_PAYMENT', startDate: null, endDate: null }, claimType: 'HOSPITALISATION', incidentDate: '2026-12-03', amount: 1, today }), 'POLICY_STATUS').status, 'FAIL');
  assert.equal(code(checkCoverage({ policy: health, claimType: 'THEFT', incidentDate: '2026-12-03', amount: 1, today }), 'CLAIM_TYPE').status, 'FAIL');
  assert.equal(code(checkCoverage({ policy: health, claimType: 'HOSPITALISATION', incidentDate: '2026-12-09', amount: 1, today }), 'PERIOD').status, 'FAIL');
  assert.equal(code(checkCoverage({ policy: health, claimType: 'HOSPITALISATION', incidentDate: '2026-11-01', amount: 1, today }), 'PERIOD').status, 'FAIL');
});

test('travel trip-delay cap is a warning, not a refusal', () => {
  const t = { status: 'ACTIVE', productCode: 'TRAVEL', sumInsured: 500000, startDate: '2026-11-20', endDate: '2026-12-20' };
  const r = checkCoverage({ policy: t, claimType: 'TRIP_DELAY', incidentDate: '2026-12-01', amount: 25000, today });
  assert.equal(r.verdict, 'PARTLY_COVERED');
  assert.equal(r.maxPayable, 10000);
});
