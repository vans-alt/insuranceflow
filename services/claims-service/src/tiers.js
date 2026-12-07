'use strict';
/**
 * Claim approval authority by amount (maker-checker above the top limit).
 *   TIER_1  ≤ ₹1,00,000             one claims officer (small clean claims may be straight-through approved)
 *   TIER_2  ₹1,00,001 – ₹5,00,000   one claims officer, never straight-through
 *   TIER_3  > ₹5,00,000             two different approvers (first approval + second approval)
 */
function tierConfig(env = process.env) {
  return { tier1Max: Number(env.CLAIM_TIER1_MAX || 100000), tier2Max: Number(env.CLAIM_TIER2_MAX || 500000) };
}

function approvalTier(amount, cfg = tierConfig()) {
  const a = Number(amount);
  if (a <= cfg.tier1Max) return { tier: 'TIER_1', approvals: 1, straightThrough: true, label: `up to ₹${cfg.tier1Max.toLocaleString('en-IN')}` };
  if (a <= cfg.tier2Max) return { tier: 'TIER_2', approvals: 1, straightThrough: false, label: `₹${(cfg.tier1Max + 1).toLocaleString('en-IN')} – ₹${cfg.tier2Max.toLocaleString('en-IN')}` };
  return { tier: 'TIER_3', approvals: 2, straightThrough: false, label: `above ₹${cfg.tier2Max.toLocaleString('en-IN')} — two approvers` };
}

/**
 * Decide what an APPROVE click does. Returns { action: 'FINAL' | 'FIRST' | 'DENY', reason }.
 * `first` is the existing first approval ({ by }) or null.
 */
function approvalStep({ amount, approverId, first, cfg = tierConfig() }) {
  const t = approvalTier(amount, cfg);
  if (t.approvals === 1) return { action: 'FINAL', reason: `${t.tier}: single approval` };
  if (!first?.by) return { action: 'FIRST', reason: `${t.tier}: first approval recorded — a second approver must confirm` };
  if (first.by === approverId) return { action: 'DENY', reason: 'The second approval must come from a different person' };
  return { action: 'FINAL', reason: `${t.tier}: second approval` };
}

module.exports = { tierConfig, approvalTier, approvalStep };
