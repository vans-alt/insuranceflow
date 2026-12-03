'use strict';
// Regenerates the PDF fixtures the agent-service tests use to lock the PDF layout contract:
//   node services/document-service/scripts/make-fixtures.js
const fs = require('node:fs');
const path = require('node:path');
const { wordingModel, scheduleModel } = require('../src/model');
const { renderPdf } = require('../src/render');

const out = path.join(__dirname, '..', '..', 'agent-service', 'tests', 'fixtures');
(async () => {
  const md = fs.readFileSync(path.join(__dirname, '..', 'content', 'wordings', 'HEALTH.md'), 'utf8');
  fs.writeFileSync(path.join(out, 'wording-HEALTH.pdf'), await renderPdf(wordingModel({ productCode: 'HEALTH', markdown: md })));
  const policy = {
    id: 'p-fixture', policyNumber: 'POL-MOTOR-2026-482913', customerId: 'u1', productCode: 'MOTOR', sumInsured: 650000,
    premium: 16871.4, termMonths: 12, status: 'ACTIVE', coverage: ['Own damage from accident, fire, flood, theft'],
    insuredDetails: { vehicleYear: 2022, registrationNumber: 'KA01AB1234', noClaimBonusPercent: 20 },
    startDate: '2026-12-02', endDate: '2027-12-01',
  };
  const customer = { fullName: 'Asha Rao', nominees: [{ name: 'Ravi Rao', relationship: 'Spouse', sharePercent: 100 }] };
  fs.writeFileSync(path.join(out, 'schedule-MOTOR.pdf'), await renderPdf(scheduleModel({ policy, customer, productName: 'Motor Secure' })));
  console.log('fixtures written to', out);
})();
