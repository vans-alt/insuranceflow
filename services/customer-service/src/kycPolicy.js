'use strict';
/**
 * What customer-service does with an AI KYC assessment (`kyc.assessed`).
 *
 *  - AUTO_VERIFIED  only when every document check passed, the history is clean and the model is confident.
 *  - AUTO_REJECTED  only on hard, deterministic evidence: invalid/forged document, number or identity mismatch,
 *                   expired document, or a confirmed fraud history. The customer can resubmit; an admin can override.
 *  - REFER          everything else stays PENDING with the assessment attached for a KYC officer (human in the loop).
 */
function kycConfig(env = process.env) {
  return {
    autoVerify: String(env.KYC_AUTO_VERIFY ?? 'true') === 'true',
    autoReject: String(env.KYC_AUTO_REJECT ?? 'true') === 'true',
    minConfidence: Number(env.KYC_AUTO_VERIFY_MIN_CONFIDENCE || 0.85),
  };
}

function kycDecision(assessment, config = kycConfig()) {
  const a = assessment || {};
  const failed = (a.checks || []).filter((c) => c.status === 'FAIL');
  const warned = (a.checks || []).filter((c) => c.status === 'WARN');
  if (a.recommendation === 'REJECT' && a.hardFail === true && config.autoReject) {
    return { action: 'REJECT', reason: `hard failure: ${failed.map((c) => c.code).join(', ') || 'history'}` };
  }
  if (a.recommendation === 'VERIFY' && config.autoVerify && !failed.length && !warned.length
      && (a.history?.riskLevel || 'NONE') === 'NONE' && Number(a.confidence) >= config.minConfidence) {
    return { action: 'VERIFY', reason: 'all checks passed, clean history' };
  }
  return { action: 'REFER', reason: failed.length || warned.length ? 'checks need a human' : 'below auto-verify threshold' };
}

module.exports = { kycConfig, kycDecision };
