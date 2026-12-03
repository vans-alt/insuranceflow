'use strict';
/**
 * Product catalogue. In production this would be owned by a product/actuarial team and
 * versioned (rate tables change by regulation). Currency: INR.
 */
const PRODUCTS = Object.freeze({
  HEALTH: {
    code: 'HEALTH',
    name: 'Health Shield',
    description: 'Individual health cover for hospitalisation, day-care and pre/post hospitalisation expenses.',
    minSumInsured: 300_000,
    maxSumInsured: 10_000_000,
    baseRatePerThousand: 12,
    terms: [12, 24, 36],
    minAge: 18,
    maxAge: 65,
    coverage: [
      'In-patient hospitalisation up to sum insured',
      'Pre-hospitalisation 60 days / post-hospitalisation 90 days',
      'All day-care procedures',
      'Road ambulance up to ₹2,000 per hospitalisation',
      'Pre-existing diseases covered after 36 months waiting period',
    ],
  },
  MOTOR: {
    code: 'MOTOR',
    name: 'Motor Secure',
    description: 'Comprehensive private car cover: own damage, theft and third-party liability.',
    minSumInsured: 100_000,
    maxSumInsured: 5_000_000,
    baseRatePerThousand: 22,
    terms: [12],
    coverage: [
      'Own damage from accident, fire, flood, theft',
      'Unlimited third-party bodily injury liability',
      'Third-party property damage up to ₹7.5 lakh',
      'Personal accident cover for owner-driver ₹15 lakh',
    ],
  },
  LIFE: {
    code: 'LIFE',
    name: 'Term Life Protect',
    description: 'Pure term life cover paying the sum insured to nominees on death during the term.',
    minSumInsured: 2_500_000,
    maxSumInsured: 100_000_000,
    baseRatePerThousand: 0.9,
    terms: [120, 240, 360],
    minAge: 18,
    maxAge: 60,
    coverage: ['Death benefit to nominees', 'Terminal illness benefit (accelerated)', 'No maturity benefit'],
  },
  TRAVEL: {
    code: 'TRAVEL',
    name: 'Travel Guard',
    description: 'Overseas and domestic travel cover: medical emergencies, trip delay, baggage loss.',
    minSumInsured: 50_000,
    maxSumInsured: 5_000_000,
    baseRatePerThousand: 6,
    terms: [1, 3, 6, 12],
    minAge: 1,
    maxAge: 80,
    coverage: ['Emergency medical expenses abroad', 'Trip delay > 6h: ₹1,000/6h', 'Checked-in baggage loss', 'Passport loss assistance'],
  },
});

module.exports = { PRODUCTS };
