# Sample data — genuine and fake documents, approved and rejected scenarios

Everything here is **synthetic test data** (each PDF says so in its footer). No real people or real ID numbers.

## Load it
```bash
docker compose up -d --build                 # stack running (wait ~2 min for Cassandra)
docker compose --profile seed run --rm seed  # or: make seed
```
Run from your own machine instead (Python 3.10+, no packages): `python sample-data/seed_scenarios.py --api http://localhost:8080/api`

Logins: every sample user → password `Demo@12345` · admins `admin@insureflow.io / Admin@12345` and
`senior@insureflow.io / Senior@12345` (second approver for claims above ₹5 lakh).

## The scenarios
| Person | KYC document | Expected KYC | Application | Claim |
|---|---|---|---|---|
| **Ananya Sharma** (Pune) | genuine PAN | ✅ VERIFIED automatically | ✅ approved automatically (good city, age 34, clean history) | ₹21,800 wrist fracture (accident), genuine bill/discharge/X-ray → AI APPROVE → auto-approved → PAID |
| **Rohan Kapoor** (Hyderabad) | genuine PAN | ✅ VERIFIED automatically | ✅ approved automatically | ₹48,000 with a **FAKE bill** (made in Canva, another patient's name, items don't add up) + illness inside the 30-day waiting period → AI REVIEW/REJECT → you reject it |
| **Vikram Singh** (Patna) | genuine PAN | ✅ VERIFIED automatically | ⏸ referred (age 60, higher-risk city) → approved by the admin in the seed | ₹6,50,000 road-accident surgery → **tier 3**: first approval by admin (seed), **second approval by senior@** (you) |
| **Priya Desai** (Ahmedabad) | genuine driving licence | ⏸ PENDING — KYC officer decides (2 claims rejected at other insurers) | — | — |
| **Rahul Verma** (Mumbai) | genuine Aadhaar | ❌ REJECTED automatically — confirmed fraud in the industry registry | — | — |
| **Kiran Mehta** (Delhi) | **FAKE** PAN — edited in Photoshop | ❌ REJECTED automatically (file edited) | — | — |
| **Sneha Iyer** (Chennai) | **FAKE** Aadhaar — printed number fails the Verhoeff checksum | ❌ REJECTED automatically | — | — |
| **Arjun Nair** (Kochi) | **EXPIRED** passport (10/03/2025) | ❌ REJECTED automatically | — | — |
| **Meera Joshi** (Bengaluru) | **SPECIMEN** PAN | ❌ REJECTED automatically | — | — |
| **Neha Gupta** (Lucknow) | **someone else's** PAN (Rajesh Kumar Gupta, different DOB) | ❌ REJECTED automatically (DOB/name mismatch) | — | — |

Without an AI model configured the deterministic checks still decide KYC (marked "rules-only"); claim assessments
then stay at REVIEW, so Ananya's claim waits for an officer instead of being auto-approved.

## Files
- `documents/kyc/*.pdf` — one identity document per person (upload them yourself in Profile & KYC to try it by hand;
  the numbers to type are in `personas.json`)
- `documents/claims/<person>/*.pdf` — claim evidence; regenerated with today's date by the seed so it falls inside
  the new policy period
- `personas.json` — who is who, what they type, expected outcomes
- `generate.py` / `pdfgen.py` — regenerate everything (`python sample-data/generate.py`); this also rewrites
  `services/agent-service/content/kyc/industry-registry.json` (the simulated fraud registry, keyed by document hash)
- `seed_scenarios.py` — drives the whole journey through the public API
