'use strict';
/**
 * Pure, explainable fraud rules. Every point added has a named flag so an adjuster
 * (or the AI agent) can explain WHY a claim was flagged. Score is capped at 100.
 */
const RULES = [
  { flag: 'FREQUENT_CLAIMANT', points: 30, test: (s) => s.recentClaimCount >= 3, why: '3+ claims by this customer in the last 90 days' },
  { flag: 'HIGH_CLAIM_RATIO', points: 25, test: (s) => s.claimToSumInsured >= 0.8, why: 'claim is ≥80% of sum insured' },
  { flag: 'EARLY_CLAIM', points: 25, test: (s) => s.daysSincePolicyStart != null && s.daysSincePolicyStart < 30, why: 'incident within 30 days of policy start' },
  { flag: 'LINKED_ACCOUNTS', points: 20, test: (s) => s.linkedCustomersWithClaims > 0, why: 'shares a phone number with another claimant' },
  { flag: 'ROUND_AMOUNT', points: 5, test: (s) => s.amount >= 50_000 && s.amount % 10_000 === 0, why: 'suspiciously round amount' },
];

function score(signals) {
  const hits = RULES.filter((r) => r.test(signals));
  return {
    score: Math.min(100, hits.reduce((a, r) => a + r.points, 0)),
    flags: hits.map((r) => r.flag),
    reasons: hits.map((r) => `${r.flag}: ${r.why}`),
    riskBand: undefined,
  };
}

function riskBand(s) {
  return s >= 60 ? 'HIGH' : s >= 30 ? 'MEDIUM' : 'LOW';
}

function evaluate(signals) {
  const r = score(signals);
  r.riskBand = riskBand(r.score);
  return r;
}

module.exports = { evaluate, RULES };
