'use strict';
/**
 * Underwriting for a new insurance application — explainable risk points, human in the loop.
 *
 *   KYC not VERIFIED                → cannot apply (409, handled by the route)
 *   score ≤ AUTO_APPROVE_MAX_SCORE  → APPROVE automatically  ("Customer A, good city, clean history → approved")
 *   otherwise                       → REFER to an underwriter, with a recommendation (APPROVE / DECLINE)
 *   Nothing is ever declined automatically.
 *
 * City tiers are ILLUSTRATIVE sample data (claim frequency / medical cost / flood exposure in a real insurer's
 * book would drive these). Edit CITY_TIER to match your own portfolio.
 */
const CITY_TIER = {
  LOW: ['pune', 'bengaluru', 'bangalore', 'hyderabad', 'chennai', 'ahmedabad', 'jaipur', 'chandigarh', 'kochi', 'mysuru',
    'coimbatore', 'indore', 'nagpur', 'vadodara', 'bhopal', 'visakhapatnam', 'thiruvananthapuram', 'nashik'],
  MEDIUM: ['mumbai', 'delhi', 'new delhi', 'gurugram', 'noida', 'kolkata', 'lucknow', 'kanpur', 'surat', 'ghaziabad',
    'thane', 'navi mumbai', 'faridabad', 'ludhiana', 'agra', 'varanasi'],
  HIGH: ['patna', 'guwahati', 'silchar', 'puri', 'cuttack', 'srinagar', 'darbhanga', 'muzaffarpur'],
};
const CITY_POINTS = { LOW: 0, MEDIUM: 10, HIGH: 25, UNKNOWN: 10 };

function cityTier(city) {
  const c = String(city || '').trim().toLowerCase();
  if (!c) return 'UNKNOWN';
  return Object.keys(CITY_TIER).find((t) => CITY_TIER[t].includes(c)) || 'UNKNOWN';
}

function ageOn(dob, today) {
  const d = new Date(`${dob}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return null;
  let a = today.getUTCFullYear() - d.getUTCFullYear();
  if (today.getUTCMonth() < d.getUTCMonth() || (today.getUTCMonth() === d.getUTCMonth() && today.getUTCDate() < d.getUTCDate())) a -= 1;
  return a;
}

function underwritingConfig(env = process.env) {
  return {
    autoApproveMaxScore: Number(env.UW_AUTO_APPROVE_MAX_SCORE || 20),
    declineRecommendScore: Number(env.UW_DECLINE_RECOMMEND_SCORE || 50),
    requireKyc: String(env.UW_REQUIRE_KYC ?? 'true') === 'true',
  };
}

/**
 * @param {object} p customer ({ dob, address.city, kyc.status }), product ({ code, maxSumInsured }), sumInsured,
 *                   claims (customer's own), policies (customer's own), today
 */
function underwrite({ customer, product, sumInsured, claims = [], policies = [], today = new Date(), config = underwritingConfig() }) {
  const factors = [];
  const add = (factor, points, detail) => factors.push({ factor, points, detail });

  const tier = cityTier(customer?.address?.city);
  add('City', CITY_POINTS[tier], `${customer?.address?.city || 'not given'} — ${tier === 'UNKNOWN' ? 'city not in rating table' : `${tier.toLowerCase()} risk area`}`);

  const age = customer?.dob ? ageOn(customer.dob, today) : null;
  if (age == null) add('Age', 15, 'date of birth missing');
  else add('Age', age <= 35 ? 0 : age <= 50 ? 10 : age <= 60 ? 20 : 30, `${age} years`);

  const share = product?.maxSumInsured ? sumInsured / product.maxSumInsured : 0;
  add('Sum insured', share > 0.8 ? 20 : share > 0.5 ? 10 : 0, `₹${Number(sumInsured).toLocaleString('en-IN')} (${Math.round(share * 100)}% of the plan maximum)`);
  if (product?.code === 'LIFE' && sumInsured >= 10000000) add('High life cover', 15, '₹1 crore or more needs financial underwriting');

  const rejected = claims.filter((c) => c.status === 'REJECTED');
  if (rejected.length) add('Claim history', Math.min(30, 15 * rejected.length), `${rejected.length} rejected claim(s) with InsureFlow`);
  const paid = claims.filter((c) => c.status === 'PAID' || c.status === 'APPROVED');
  if (paid.length >= 3) add('Claim frequency', 10, `${paid.length} paid claims`);
  const cancelled = policies.filter((p) => p.status === 'CANCELLED');
  if (cancelled.length >= 2) add('Policy history', 10, `${cancelled.length} cancelled policies`);
  if (!rejected.length && !cancelled.length) add('History', 0, 'no adverse history');

  const score = factors.reduce((s, f) => s + f.points, 0);
  const riskLevel = score <= config.autoApproveMaxScore ? 'LOW' : score < config.declineRecommendScore ? 'MEDIUM' : 'HIGH';
  const decision = riskLevel === 'LOW' ? 'APPROVE' : 'REFER';
  const recommendation = riskLevel === 'HIGH' ? 'DECLINE' : 'APPROVE';
  const summary = decision === 'APPROVE'
    ? `Low risk (score ${score}) — approved automatically.`
    : `Risk score ${score} (${riskLevel.toLowerCase()}) — referred to an underwriter; suggested: ${recommendation.toLowerCase()}.`;
  return { decision, recommendation, score, riskLevel, cityTier: tier, factors, summary };
}

module.exports = { underwrite, underwritingConfig, cityTier, CITY_TIER };
