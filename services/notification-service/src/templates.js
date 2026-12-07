'use strict';
/** Event → (recipient, message) mapping. Add a key here to notify on a new event type. */
const inr = (n) => `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

const TEMPLATES = {
  'user.registered': (d) => ({ to: d.userId, subject: 'Welcome to InsureFlow', body: `Hi ${d.fullName}, your account is ready. Complete your KYC to buy a policy.` }),
  'customer.kyc_updated': (d) => ({ to: d.customerId, subject: `KYC ${d.status.toLowerCase()}`, body: d.status === 'VERIFIED' ? 'Your KYC is verified.' : `Your KYC was rejected: ${d.note || 'please resubmit'}.` }),
  'policy.referred': (d) => ({ to: d.customerId, subject: `Application ${d.policyNumber} in review`, body: 'Thanks for applying. An underwriter is reviewing your application — usually within one working day. You can pay once it is approved.' }),
  'policy.declined': (d) => ({ to: d.customerId, subject: `Application ${d.policyNumber} not approved`, body: `We're unable to offer this cover. ${d.note || ''}`.trim() }),
  'policy.created': (d) => ({ to: d.customerId, subject: `Policy ${d.policyNumber} created`, body: `Pay ${inr(d.premium)} within 15 days to activate your policy.` }),
  'payment.completed': (d) => ({ to: d.customerId, subject: 'Payment received', body: `We received ${inr(d.amount)} for policy ${d.policyNumber}.` }),
  'policy.activated': (d) => ({ to: d.customerId, subject: `Policy ${d.policyNumber} is active`, body: `Cover runs from ${d.startDate} to ${d.endDate}.` }),
  'policy.cancelled': (d) => ({ to: d.customerId, subject: `Policy ${d.policyNumber} cancelled`, body: `Reason: ${d.reason}` }),
  'claim.filed': (d) => ({ to: d.customerId, subject: `Claim ${d.claimNumber} received`, body: `We've registered your claim for ${inr(d.amount)}. We'll update you within 48 hours.` }),
  'claim.approved': (d) => ({ to: d.customerId, subject: `Claim ${d.claimNumber} approved`, body: `Approved amount ${inr(d.approvedAmount)}. Payout is being processed.` }),
  // The AI pre-check tells the claimant ONLY what is missing — never the recommendation or confidence.
  'claim.assessed': (d) => (d.missingDocuments && d.missingDocuments.length
    ? { to: d.customerId, subject: `Claim ${d.claimNumber}: documents needed`, body: `To process your claim, please upload: ${d.missingDocuments.join('; ')}. Go to My claims → ${d.claimNumber} → Add documents.` }
    : null),
  'claim.rejected': (d) => ({ to: d.customerId, subject: `Claim ${d.claimNumber} update`, body: `Your claim could not be approved. Reason: ${d.note}` }),
  // Only PRIVATE documents notify their owner; public wordings return null (no recipient).
  // The customer uploaded claim evidence themselves, so no "document ready" message for it.
  'document.published': (d) => (d.visibility === 'PRIVATE' && d.ownerId && d.docType !== 'CLAIM_EVIDENCE'
    ? { to: d.ownerId, subject: `${d.title} is ready`, body: d.version > 1 ? `An updated version (v${d.version}) is available under Documents.` : 'Download it any time from the Documents page.' }
    : null),
  'payout.completed': (d) => ({ to: d.customerId, subject: 'Claim payout sent', body: `${inr(d.amount)} has been transferred for claim ${d.claimNumber}.` }),
};

module.exports = { TEMPLATES };
