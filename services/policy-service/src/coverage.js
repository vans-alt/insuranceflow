'use strict';
/**
 * Policy coverage validation — "is this incident covered by this policy?" BEFORE a claim is filed (and as an input
 * to the AI claim assessment). Pure, explainable, unit-tested. Each check names the wording section (`clause`) that
 * governs it, so the agent can quote the exact clause from the policy wording (RAG).
 *
 * Result: COVERED (every check passed) · PARTLY_COVERED (a limit or condition applies) · NOT_COVERED (a hard rule fails).
 * Indicative only: the final decision is made on the claim with its documents.
 */
const CLAIM_TYPES = {
  HEALTH: ['HOSPITALISATION', 'DAY_CARE', 'OTHER'],
  MOTOR: ['ACCIDENT', 'THEFT', 'NATURAL_CALAMITY', 'THIRD_PARTY', 'OTHER'],
  LIFE: ['DEATH', 'TERMINAL_ILLNESS'],
  TRAVEL: ['MEDICAL_EMERGENCY', 'TRIP_DELAY', 'BAGGAGE_LOSS', 'OTHER'],
};
const SPECIFIC_ILLNESSES = ['cataract', 'hernia', 'joint replacement', 'knee replacement', 'hip replacement', 'sinusitis', 'kidney stone'];
const DAY = 86400000;

const isoDate = (d) => (d instanceof Date ? d : new Date(`${String(d).slice(0, 10)}T00:00:00Z`));
const days = (from, to) => Math.floor((isoDate(to) - isoDate(from)) / DAY);
const inr = (n) => `₹${Number(n).toLocaleString('en-IN')}`;

/**
 * @param {object} p
 *   policy        { status, productCode, sumInsured, startDate, endDate }
 *   claimType, incidentDate (YYYY-MM-DD), amount
 *   cause         ACCIDENT | ILLNESS | OTHER   (health/travel: accidents skip the initial waiting period)
 *   condition     optional free text (diagnosis / procedure) to spot specific-illness waiting periods
 *   preExisting   true when the condition existed before the policy started
 *   priorClaims   claims on THIS policy ({ status, amount, approvedAmount })
 */
function checkCoverage({ policy, claimType, incidentDate, amount, cause = 'OTHER', condition = '', preExisting = false, priorClaims = [], today = new Date() }) {
  const checks = [];
  const add = (code, label, status, detail, clause) => checks.push({ code, label, status, detail, clause });
  const product = policy.productCode;

  // 1. Policy in force
  const inForce = policy.status === 'ACTIVE' || (policy.status === 'EXPIRED' && policy.endDate && incidentDate <= String(policy.endDate).slice(0, 10));
  add('POLICY_STATUS', 'Policy is in force', inForce ? 'PASS' : 'FAIL',
    inForce ? `Policy is ${policy.status.toLowerCase()}` : `Policy is ${policy.status.replace(/_/g, ' ').toLowerCase()} — claims need an active policy`, 'Policy period');

  // 2. Incident inside the policy period, not in the future
  const start = policy.startDate && String(policy.startDate).slice(0, 10);
  const end = policy.endDate && String(policy.endDate).slice(0, 10);
  const todayIso = isoDate(today).toISOString().slice(0, 10);
  if (incidentDate > todayIso) add('PERIOD', 'Incident date inside the cover period', 'FAIL', 'The incident date is in the future', 'Policy period');
  else if (!start || !end) add('PERIOD', 'Incident date inside the cover period', 'FAIL', 'The policy has no cover period yet (premium not paid)', 'Policy period');
  else if (incidentDate < start || incidentDate > end) add('PERIOD', 'Incident date inside the cover period', 'FAIL', `Cover runs ${start} to ${end}`, 'Policy period');
  else add('PERIOD', 'Incident date inside the cover period', 'PASS', `Cover runs ${start} to ${end}`, 'Policy period');

  // 3. Claim type exists for this product
  const types = CLAIM_TYPES[product] || [];
  add('CLAIM_TYPE', 'Claim type is part of this plan', types.includes(claimType) ? 'PASS' : 'FAIL',
    types.includes(claimType) ? claimType.replace(/_/g, ' ').toLowerCase() : `${product} covers: ${types.join(', ').toLowerCase()}`, 'Cover');

  // 4. Waiting periods and product-specific conditions
  const age = start ? days(start, incidentDate) : 0;
  const text = String(condition || '').toLowerCase();
  if (product === 'HEALTH') {
    if (cause !== 'ACCIDENT' && age < 30) add('WAITING_INITIAL', '30-day initial waiting period', 'FAIL', `Illness ${age} day(s) after the policy started; accidents are covered from day one`, 'Waiting periods');
    else add('WAITING_INITIAL', '30-day initial waiting period', 'PASS', cause === 'ACCIDENT' ? 'Accidents are covered from day one' : `${age} days since the policy started`, 'Waiting periods');
    const specific = SPECIFIC_ILLNESSES.find((s) => text.includes(s));
    if (specific) {
      add('WAITING_SPECIFIC', 'Specific-illness waiting period (24 months)', age < 730 ? 'FAIL' : 'PASS',
        age < 730 ? `${specific}: covered after 24 months of continuous cover (${age} days so far)` : `${specific}: 24 months completed`, 'Waiting periods');
    }
    if (preExisting) {
      add('WAITING_PED', 'Pre-existing disease waiting period (36 months)', age < 1095 ? 'FAIL' : 'PASS',
        age < 1095 ? `Pre-existing conditions are covered after 36 months (${age} days so far)` : '36 months completed', 'Waiting periods');
    }
  }
  if (product === 'LIFE' && claimType === 'DEATH' && /suicide/.test(text) && age < 365) {
    add('SUICIDE_CLAUSE', 'Suicide exclusion (first 12 months)', 'WARN', 'Within 12 months: nominees receive 80% of premiums paid instead of the sum insured', 'Suicide exclusion');
  }
  if (product === 'TRAVEL' && claimType === 'TRIP_DELAY' && amount > 10000) {
    add('TRIP_DELAY_CAP', 'Trip-delay limit', 'WARN', '₹1,000 per full 6 hours of delay, at most ₹10,000 per trip', 'Trip delay');
  }

  // 5. Cover left on the sum insured
  const used = priorClaims.filter((c) => ['APPROVED', 'PAID'].includes(c.status)).reduce((s, c) => s + Number(c.approvedAmount ?? c.amount ?? 0), 0);
  const remaining = Math.max(0, Number(policy.sumInsured) - used);
  if (amount <= remaining) add('SUM_INSURED', 'Within the cover left', 'PASS', `${inr(remaining)} of ${inr(policy.sumInsured)} left`, 'Sum insured');
  else if (remaining > 0) add('SUM_INSURED', 'Within the cover left', 'WARN', `Only ${inr(remaining)} of cover is left; at most that can be paid`, 'Sum insured');
  else add('SUM_INSURED', 'Within the cover left', 'FAIL', 'The sum insured has been used up for this policy year', 'Sum insured');

  const verdict = checks.some((c) => c.status === 'FAIL') ? 'NOT_COVERED' : checks.some((c) => c.status === 'WARN') ? 'PARTLY_COVERED' : 'COVERED';
  const maxPayable = verdict === 'NOT_COVERED' ? 0 : Math.min(amount, remaining, product === 'TRAVEL' && claimType === 'TRIP_DELAY' ? 10000 : Infinity);
  return { verdict, checks, remainingCover: remaining, maxPayable, indicative: true };
}

module.exports = { checkCoverage, CLAIM_TYPES };
