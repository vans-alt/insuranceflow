'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { kycDecision } = require('../src/kycPolicy');

const cfg = { autoVerify: true, autoReject: true, minConfidence: 0.85 };
const pass = (code) => ({ code, label: code, status: 'PASS' });

test('clean, confident assessment is verified automatically', () => {
  const d = kycDecision({ recommendation: 'VERIFY', confidence: 0.93, checks: [pass('FORMAT'), pass('NAME')], history: { riskLevel: 'NONE' } }, cfg);
  assert.equal(d.action, 'VERIFY');
});

test('any warning or history signal sends a VERIFY to a human', () => {
  assert.equal(kycDecision({ recommendation: 'VERIFY', confidence: 0.95, checks: [{ code: 'DOB', status: 'WARN' }], history: { riskLevel: 'NONE' } }, cfg).action, 'REFER');
  assert.equal(kycDecision({ recommendation: 'VERIFY', confidence: 0.95, checks: [pass('X')], history: { riskLevel: 'LOW' } }, cfg).action, 'REFER');
  assert.equal(kycDecision({ recommendation: 'VERIFY', confidence: 0.7, checks: [pass('X')], history: { riskLevel: 'NONE' } }, cfg).action, 'REFER');
});

test('REJECT is automatic only with hard evidence', () => {
  assert.equal(kycDecision({ recommendation: 'REJECT', hardFail: true, confidence: 0.9, checks: [{ code: 'CHECKSUM', status: 'FAIL' }], history: { riskLevel: 'NONE' } }, cfg).action, 'REJECT');
  assert.equal(kycDecision({ recommendation: 'REJECT', hardFail: false, confidence: 0.9, checks: [], history: { riskLevel: 'MEDIUM' } }, cfg).action, 'REFER');
});

test('auto decisions can be switched off', () => {
  const off = { autoVerify: false, autoReject: false, minConfidence: 0.85 };
  assert.equal(kycDecision({ recommendation: 'REJECT', hardFail: true, checks: [], history: { riskLevel: 'HIGH' } }, off).action, 'REFER');
  assert.equal(kycDecision({ recommendation: 'VERIFY', confidence: 1, checks: [], history: { riskLevel: 'NONE' } }, off).action, 'REFER');
});

const { idNumberProblem } = require('../src/idFormats');
test('typed ID numbers are format-checked (Aadhaar uses Verhoeff)', () => {
  assert.equal(idNumberProblem('PAN', 'ABCPS1234K'), null);
  assert.match(idNumberProblem('PAN', 'ABCCS1234K'), /personal PAN/);
  assert.match(idNumberProblem('PAN', '12345'), /PAN looks like/);
  assert.equal(idNumberProblem('AADHAAR', '234123412346'), null);
  assert.match(idNumberProblem('AADHAAR', '234123412345'), /not valid/);
  assert.equal(idNumberProblem('PASSPORT', 'K1234567'), null);
  assert.equal(idNumberProblem('DRIVING_LICENSE', 'MH1220150012345'), null);
});
