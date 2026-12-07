'use strict';
/**
 * Straight-through processing (STP) policy — pure and unit-tested.
 *
 * Real insurers auto-settle small, clean claims and send everything else to a person. Here an AI
 * recommendation can auto-APPROVE only when EVERY condition holds; it can NEVER auto-reject.
 * Off by default (AUTO_APPROVE_MAX_AMOUNT=0).
 */
function stpConfig(env = process.env) {
  return {
    maxAmount: Number(env.AUTO_APPROVE_MAX_AMOUNT || 0),
    minConfidence: Number(env.AUTO_APPROVE_MIN_CONFIDENCE || 0.85),
    maxFraudScore: Number(env.AUTO_APPROVE_MAX_FRAUD_SCORE || 29), // < 30 = LOW band in fraud-service
    tier1Max: Number(env.CLAIM_TIER1_MAX || 100000), // straight-through only inside the first approval tier
  };
}

/** @returns {{ approve: boolean, amount?: number, reason: string }} */
function straightThroughDecision({ claim, assessment, config }) {
  const no = (reason) => ({ approve: false, reason });
  if (!(config.maxAmount > 0)) return no('straight-through processing is off');
  if (claim.status !== 'UNDER_REVIEW') return no(`claim is ${claim.status}`);
  if (Number(claim.amount) > (config.tier1Max ?? 100000)) return no('claim is above the first approval tier — a claims officer decides');
  if (assessment.recommendation !== 'APPROVE') return no(`AI recommends ${assessment.recommendation}`);
  if (!(assessment.confidence >= config.minConfidence)) return no(`confidence ${assessment.confidence} below ${config.minConfidence}`);
  if (claim.fraudScore == null) return no('fraud score not available yet');
  if (claim.fraudScore > config.maxFraudScore) return no(`fraud score ${claim.fraudScore} too high`);
  if ((assessment.missingDocuments || []).length) return no('documents missing');
  if (assessment.inputs?.kycStatus !== 'VERIFIED') return no('KYC not verified');
  const amount = Math.min(Number(assessment.suggestedAmount ?? claim.amount), Number(claim.amount));
  if (!(amount > 0)) return no('no payable amount');
  if (amount > config.maxAmount) return no(`amount ${amount} above auto-approve limit ${config.maxAmount}`);
  return { approve: true, amount, reason: `auto-approved: AI APPROVE (${assessment.confidence}), fraud score ${claim.fraudScore}, documents complete, KYC verified` };
}

module.exports = { stpConfig, straightThroughDecision };
