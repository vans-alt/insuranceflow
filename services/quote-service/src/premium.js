'use strict';
/**
 * Pure premium-rating engine — no I/O, fully unit tested (tests/premium.test.js).
 * premium = (SI / 1000) × baseRate × (term / 12) × Π(rating factors) ; + 18% GST
 */
const GST_RATE = 0.18;
const round2 = (n) => Math.round(n * 100) / 100;

class RatingError extends Error {
  constructor(message) { super(message); this.status = 422; this.code = 'RATING_ERROR'; }
}

function ageBand(product, age) {
  if (product.code === 'LIFE') return age <= 30 ? 1 : age <= 40 ? 1.6 : age <= 50 ? 2.8 : 4.5;
  if (product.code === 'TRAVEL') return age <= 40 ? 1 : age <= 60 ? 1.5 : 2.5;
  return age <= 35 ? 1 : age <= 45 ? 1.3 : age <= 60 ? 1.8 : 2.6; // HEALTH
}

const TRAVEL_REGION = { DOMESTIC: 0.5, ASIA: 1, EUROPE: 1.4, USA_CANADA: 1.9, WORLDWIDE: 2.1 };
const NCB_ALLOWED = [0, 20, 25, 35, 45, 50];

function validateInput(product, input) {
  const { sumInsured, termMonths, applicant = {}, vehicle, destination } = input;
  if (!(sumInsured >= product.minSumInsured && sumInsured <= product.maxSumInsured)) {
    throw new RatingError(`sumInsured must be between ${product.minSumInsured} and ${product.maxSumInsured}`);
  }
  if (!product.terms.includes(termMonths)) throw new RatingError(`termMonths must be one of ${product.terms.join(', ')}`);
  if (product.minAge != null) {
    if (typeof applicant.age !== 'number') throw new RatingError('applicant.age is required');
    if (applicant.age < product.minAge || applicant.age > product.maxAge) {
      throw new RatingError(`applicant age must be ${product.minAge}–${product.maxAge}`);
    }
  }
  if (product.code === 'MOTOR') {
    if (!vehicle?.year || !vehicle?.registrationNumber) throw new RatingError('vehicle.year and vehicle.registrationNumber are required');
    if (vehicle.noClaimBonusPercent != null && !NCB_ALLOWED.includes(vehicle.noClaimBonusPercent)) {
      throw new RatingError(`noClaimBonusPercent must be one of ${NCB_ALLOWED.join(', ')}`);
    }
  }
  if (product.code === 'TRAVEL' && !TRAVEL_REGION[destination]) {
    throw new RatingError(`destination must be one of ${Object.keys(TRAVEL_REGION).join(', ')}`);
  }
}

function calculatePremium(product, input, now = new Date()) {
  validateInput(product, input);
  const { sumInsured, termMonths, applicant = {}, vehicle = {}, destination } = input;
  const factors = [];
  let premium = (sumInsured / 1000) * product.baseRatePerThousand * (termMonths / 12);
  const apply = (name, multiplier) => {
    if (multiplier === 1) return;
    factors.push({ name, multiplier });
    premium *= multiplier;
  };

  if (['HEALTH', 'LIFE', 'TRAVEL'].includes(product.code)) apply(`age_band_${applicant.age}`, ageBand(product, applicant.age));
  if (applicant.smoker) apply('smoker', product.code === 'LIFE' ? 1.6 : 1.25);

  if (product.code === 'HEALTH') {
    const conditions = Math.min((applicant.preExistingConditions || []).length, 3);
    apply('pre_existing_conditions', 1 + 0.15 * conditions);
    if (termMonths === 24) apply('multi_year_discount', 0.95);
    if (termMonths === 36) apply('multi_year_discount', 0.9);
  }
  if (product.code === 'MOTOR') {
    const vehicleAge = Math.max(0, now.getFullYear() - vehicle.year);
    apply('vehicle_age', Math.min(1 + 0.05 * vehicleAge, 2));
    if (vehicle.noClaimBonusPercent) apply('no_claim_bonus', 1 - vehicle.noClaimBonusPercent / 100);
  }
  if (product.code === 'TRAVEL') apply(`region_${destination}`, TRAVEL_REGION[destination]);

  const netPremium = round2(premium);
  const tax = round2(netPremium * GST_RATE);
  return { netPremium, tax, taxRate: GST_RATE, totalPremium: round2(netPremium + tax), currency: 'INR', factors };
}

module.exports = { calculatePremium, RatingError, TRAVEL_REGION };
