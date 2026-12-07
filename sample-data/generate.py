"""Generate the InsureFlow sample data: genuine and fake KYC documents, claim documents, and the
simulated industry fraud registry used for KYC history checks.

    python sample-data/generate.py                      # claim documents dated around today
    python sample-data/generate.py --incident 2026-12-03

Outputs
  sample-data/documents/kyc/*.pdf                 one identity document per persona (genuine or fake)
  sample-data/documents/claims/<persona>/*.pdf    claim evidence (genuine and fake)
  sample-data/personas.json                       who is who, what they type, and the expected outcome
  services/agent-service/content/kyc/industry-registry.json   history records keyed by document hash

Every person, number and document here is SYNTHETIC test data — each PDF carries a footer saying so.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
from datetime import date, datetime, timedelta
from pathlib import Path

from pdfgen import Pdf

ROOT = Path(__file__).resolve().parent
REPO = ROOT.parent
FOOTER = "Synthetic test document - InsureFlow demo data - not a real identity document"

# ───────── Verhoeff (Aadhaar check digit) ─────────
D = [[0,1,2,3,4,5,6,7,8,9],[1,2,3,4,0,6,7,8,9,5],[2,3,4,0,1,7,8,9,5,6],[3,4,0,1,2,8,9,5,6,7],[4,0,1,2,3,9,5,6,7,8],
     [5,9,8,7,6,0,4,3,2,1],[6,5,9,8,7,1,0,4,3,2],[7,6,5,9,8,2,1,0,4,3],[8,7,6,5,9,3,2,1,0,4],[9,8,7,6,5,4,3,2,1,0]]
P = [[0,1,2,3,4,5,6,7,8,9],[1,5,7,6,2,8,3,0,9,4],[5,8,0,3,7,9,6,1,4,2],[8,9,1,6,0,4,3,5,2,7],[9,4,5,3,1,2,6,8,7,0],
     [4,2,8,6,5,7,3,9,0,1],[2,7,9,3,8,0,6,4,1,5],[7,0,4,6,9,1,3,2,5,8]]
INV = [0,4,3,2,1,5,6,7,8,9]


def verhoeff_digit(num: str) -> str:
    c = 0
    for i, ch in enumerate(reversed(num)):
        c = D[c][P[(i + 1) % 8][int(ch)]]
    return str(INV[c])


def aadhaar(base11: str) -> str:
    return base11 + verhoeff_digit(base11)


def kyc_hash(doc_type: str, number: str) -> str:
    return hashlib.sha256(f"{doc_type}:{number.replace(' ', '').upper()}".encode()).hexdigest()


def dmy(iso: str) -> str:
    y, m, d = iso.split("-")
    return f"{d}/{m}/{y}"


def rs(n: int) -> str:
    """Indian digit grouping: 650000 -> 6,50,000."""
    x = str(int(n))
    if len(x) <= 3:
        return x
    head, tail = x[:-3], x[-3:]
    head = re.sub(r"(\d)(?=(\d\d)+$)", r"\1,", head)
    return f"{head},{tail}"


def spaced(a: str) -> str:
    return f"{a[:4]} {a[4:8]} {a[8:]}"


# ───────── personas ─────────
SNEHA_REAL = aadhaar("72413865093")
PERSONAS = [
    {"key": "ananya", "name": "Ananya Sharma", "email": "ananya.sharma@example.com", "dob": "1992-08-15", "gender": "FEMALE",
     "phone": "9822011223", "city": "Pune", "state": "MH", "postalCode": "411045",
     "kyc": {"type": "PAN", "number": "BQSPS4821K", "file": "ananya-pan-genuine.pdf"},
     "application": {"product": "HEALTH", "sumInsured": 500000, "termMonths": 12},
     "claim": {"type": "HOSPITALISATION", "amount": 21800, "folder": "ananya-genuine",
               "description": "Fell from my scooter on Baner Road and fractured my right wrist. Admitted to Sunrise Multispeciality Hospital for 2 days; closed reduction and cast."},
     "expected": {"kyc": "VERIFIED (automatic)", "application": "APPROVED automatically (good city, clean history)",
                  "claim": "Accident (covered from day one), documents complete and genuine → AI APPROVE → auto-approved (≤ ₹25,000) → PAID"}},
    {"key": "rohan", "name": "Rohan Kapoor", "email": "rohan.kapoor@example.com", "dob": "1991-07-07", "gender": "MALE",
     "phone": "9849012345", "city": "Hyderabad", "state": "TG", "postalCode": "500081",
     "kyc": {"type": "PAN", "number": "AZKPK3307H", "file": "rohan-pan-genuine.pdf"},
     "application": {"product": "HEALTH", "sumInsured": 500000, "termMonths": 12},
     "claim": {"type": "HOSPITALISATION", "amount": 48000, "folder": "rohan-fake",
               "description": "Admitted to City Care Hospital with acute gastroenteritis and dehydration, discharged next day."},
     "expected": {"kyc": "VERIFIED (automatic)", "application": "APPROVED automatically",
                  "claim": "FAKE bill (edited in Canva, another patient's name, items don't add up to the total) + illness inside the 30-day waiting period → AI REVIEW/REJECT → officer rejects"}},
    {"key": "vikram", "name": "Vikram Singh", "email": "vikram.singh@example.com", "dob": "1966-02-01", "gender": "MALE",
     "phone": "9431055667", "city": "Patna", "state": "BR", "postalCode": "800001",
     "kyc": {"type": "PAN", "number": "DVSPS5521M", "file": "vikram-pan-genuine.pdf"},
     "application": {"product": "HEALTH", "sumInsured": 1000000, "termMonths": 12},
     "claim": {"type": "HOSPITALISATION", "amount": 650000, "folder": "vikram-genuine-large",
               "description": "Road traffic accident on NH-31: fractured right femur and pelvis. Surgery (intramedullary nailing and pelvic fixation), 3 days ICU, 9 days in hospital at Ganga Ortho & Trauma Centre."},
     "expected": {"kyc": "VERIFIED (automatic)", "application": "REFERRED to underwriter (age 60, higher-risk city) → admin approves",
                  "claim": "₹6.5 lakh = tier 3 → needs two different approvers (admin + senior)"}},
    {"key": "priya", "name": "Priya Desai", "email": "priya.desai@example.com", "dob": "1987-09-09", "gender": "FEMALE",
     "phone": "9898012340", "city": "Ahmedabad", "state": "GJ", "postalCode": "380015",
     "kyc": {"type": "DRIVING_LICENSE", "number": "GJ0120090012345", "file": "priya-dl-genuine.pdf"},
     "expected": {"kyc": "PENDING → KYC officer decides (genuine document, but 2 claims rejected at other insurers)"}},
    {"key": "rahul", "name": "Rahul Verma", "email": "rahul.verma@example.com", "dob": "1985-03-22", "gender": "MALE",
     "phone": "9820098765", "city": "Mumbai", "state": "MH", "postalCode": "400053",
     "kyc": {"type": "AADHAAR", "number": aadhaar("58271946302"), "file": "rahul-aadhaar-genuine.pdf"},
     "expected": {"kyc": "REJECTED (automatic) — genuine document, but confirmed insurance fraud in the industry registry"}},
    {"key": "kiran", "name": "Kiran Mehta", "email": "kiran.mehta@example.com", "dob": "1990-11-05", "gender": "MALE",
     "phone": "9810033221", "city": "Delhi", "state": "DL", "postalCode": "110017",
     "kyc": {"type": "PAN", "number": "CKMPM7314Q", "file": "kiran-pan-FAKE-photoshop.pdf", "producer": "Adobe Photoshop 25.0 (Windows)"},
     "expected": {"kyc": "REJECTED (automatic) — file was produced with Photoshop (edited document)"}},
    {"key": "sneha", "name": "Sneha Iyer", "email": "sneha.iyer@example.com", "dob": "1995-06-30", "gender": "FEMALE",
     "phone": "9840076543", "city": "Chennai", "state": "TN", "postalCode": "600020",
     "kyc": {"type": "AADHAAR", "number": SNEHA_REAL, "file": "sneha-aadhaar-FAKE-checksum.pdf",
             "printed": SNEHA_REAL[:-1] + str((int(SNEHA_REAL[-1]) + 3) % 10)},
     "expected": {"kyc": "REJECTED (automatic) — the Aadhaar number printed on the file fails the Verhoeff checksum"}},
    {"key": "arjun", "name": "Arjun Nair", "email": "arjun.nair@example.com", "dob": "1988-01-12", "gender": "MALE",
     "phone": "9847011122", "city": "Kochi", "state": "KL", "postalCode": "682016",
     "kyc": {"type": "PASSPORT", "number": "M4821736", "file": "arjun-passport-EXPIRED.pdf", "expiry": "2025-03-10"},
     "expected": {"kyc": "REJECTED (automatic) — passport expired on 10/03/2025"}},
    {"key": "meera", "name": "Meera Joshi", "email": "meera.joshi@example.com", "dob": "1993-04-18", "gender": "FEMALE",
     "phone": "9886011990", "city": "Bengaluru", "state": "KA", "postalCode": "560034",
     "kyc": {"type": "PAN", "number": "AMJPJ6611C", "file": "meera-pan-SPECIMEN.pdf", "specimen": True},
     "expected": {"kyc": "REJECTED (automatic) — uploaded a SPECIMEN copy, not her own document"}},
    {"key": "neha", "name": "Neha Gupta", "email": "neha.gupta@example.com", "dob": "1996-12-02", "gender": "FEMALE",
     "phone": "9839012678", "city": "Lucknow", "state": "UP", "postalCode": "226010",
     "kyc": {"type": "PAN", "number": "BRGPG2468L", "file": "neha-pan-SOMEONE-ELSE.pdf",
             "doc_name": "Rajesh Kumar Gupta", "doc_dob": "1968-05-14"},
     "expected": {"kyc": "REJECTED (automatic) — the PAN belongs to someone else (name and date of birth don't match)"}},
]
PASSWORD = "Demo@12345"

REGISTRY = {
    "rahul": [{"type": "FRAUD_CONFIRMED", "insurer": "Sahyadri General Insurance (sample)", "year": 2024,
               "detail": "staged motor accident; claim repudiated and reported"}],
    "priya": [{"type": "CLAIM_REJECTED", "insurer": "Konkan Health Insurance (sample)", "year": 2023, "detail": "pre-existing disease not disclosed"},
              {"type": "CLAIM_REJECTED", "insurer": "Narmada Assurance (sample)", "year": 2025, "detail": "hospital bills could not be verified"}],
}


# ───────── KYC documents ─────────
def frame(pdf: Pdf, title: str, subtitle: str) -> None:
    pdf.rect(40, 40, 515, 300, fill=(0.96, 0.97, 0.99))
    pdf.text(60, 72, title, 15, bold=True, color=(0.08, 0.13, 0.24))
    pdf.text(60, 92, subtitle, 10, color=(0.3, 0.3, 0.3))
    pdf.line(60, 104, 535, 104)
    pdf.text(60, 800, FOOTER, 8, color=(0.5, 0.5, 0.5))


def kyc_document(p: dict, out: Path) -> None:
    k = p["kyc"]
    name = k.get("doc_name", p["name"])
    dob = k.get("doc_dob", p["dob"])
    pdf = Pdf()
    if k["type"] == "PAN":
        frame(pdf, "INCOME TAX DEPARTMENT", "Govt. of India  -  Permanent Account Number Card")
        y = pdf.lines(60, 132, [f"Permanent Account Number:  {k.get('printed', k['number'])}", f"Name:  {name.upper()}",
                                f"Father's Name:  {('SURESH ' + name.split()[-1]).upper()}", f"Date of Birth:  {dmy(dob)}"], 12, 22)
    elif k["type"] == "AADHAAR":
        frame(pdf, "Government of India", "Unique Identification Authority of India  -  Aadhaar")
        y = pdf.lines(60, 132, [f"Name:  {name}", f"DOB:  {dmy(dob)}", f"Gender:  {p['gender'].title()}",
                                f"Aadhaar No.:  {spaced(k.get('printed', k['number']))}", "Mera Aadhaar, Meri Pehchaan"], 12, 22)
    elif k["type"] == "PASSPORT":
        frame(pdf, "REPUBLIC OF INDIA", "Passport")
        expiry = k.get("expiry", "2034-01-01")
        issue = f"{int(expiry[:4]) - 10}{expiry[4:]}"
        y = pdf.lines(60, 132, [f"Passport No.:  {k['number']}", f"Surname:  {name.split()[-1].upper()}",
                                f"Given Name(s):  {' '.join(name.split()[:-1]).upper()}", f"Date of Birth:  {dmy(dob)}",
                                f"Place of Issue:  {p['city'].upper()}", f"Date of Issue:  {dmy(issue)}", f"Date of Expiry:  {dmy(expiry)}"], 12, 22)
    else:  # DRIVING_LICENSE
        frame(pdf, "Transport Department, Government of Gujarat", "Driving Licence  -  Union of India")
        y = pdf.lines(60, 132, [f"DL No.:  {k['number'][:4]} {k['number'][4:]}", f"Name:  {name}", f"Date of Birth:  {dmy(dob)}",
                                "Date of Issue:  14/06/2009", "Valid Till:  13/06/2029", "Class of Vehicle:  LMV, MCWG"], 12, 22)
    if k.get("specimen"):
        pdf.text(150, 300, "SPECIMEN", 48, bold=True, color=(0.85, 0.2, 0.2))
    producer = k.get("producer", {"PAN": "Protean eGov e-PAN service", "AADHAAR": "UIDAI e-Aadhaar service",
                                  "PASSPORT": "Passport Seva scan station", "DRIVING_LICENSE": "Sarathi DL print service"}[k["type"]])
    created = datetime(2024, 5, 2, 10, 15)
    pdf.save(str(out / k["file"]), title=f"{k['type']} - {name}", producer=producer, created=created,
             modified=created + timedelta(days=400) if "photoshop" in producer.lower() else created)


# ───────── claim documents ─────────
HOSPITAL = "Sunrise Multispeciality Hospital"


def claim_docs(p: dict, folder: Path, incident: date) -> list[dict]:
    folder.mkdir(parents=True, exist_ok=True)
    adm, dis = incident, incident + timedelta(days=3)
    files = []

    def save(pdf: Pdf, fname: str, category: str, producer: str, title: str) -> None:
        pdf.text(60, 800, FOOTER.replace("identity document", "medical record"), 8, color=(0.5, 0.5, 0.5))
        pdf.save(str(folder / fname), title=title, producer=producer)
        files.append({"file": f"{folder.name}/{fname}", "category": category})

    if p["key"] == "ananya":
        d = Pdf()
        d.text(60, 60, HOSPITAL, 16, bold=True).text(60, 80, "Baner Road, Pune 411045  -  NABH accredited", 9)
        d.text(60, 116, "DISCHARGE SUMMARY", 13, bold=True)
        d.lines(60, 142, [f"Patient: {p['name']}    Age/Sex: 34 / F    UHID: SMH-2026-118342",
                          f"Date of admission: {dmy(adm.isoformat())}    Date of discharge: {dmy((adm + timedelta(days=2)).isoformat())}",
                          "Consultant: Dr. A. Kulkarni (MS, Orthopaedics)",
                          "History: fall from two-wheeler on the day of admission (road accident, MLC No. 2231).",
                          "Diagnosis: Closed fracture, distal radius (right)",
                          "Procedure: Closed reduction under sedation, below-elbow cast applied.",
                          "Condition at discharge: stable, neurovascularly intact.",
                          "Advice: arm sling, review after 3 weeks with X-ray."], 11, 18)
        save(d, "discharge-summary.pdf", "DISCHARGE_SUMMARY", "Sunrise HMS v4.2", "Discharge summary")
        b = Pdf()
        b.text(60, 60, HOSPITAL, 16, bold=True).text(60, 80, "GSTIN 27AACCS1234F1Z5", 9)
        b.text(60, 116, f"FINAL BILL  -  Bill No. SMH/IP/26/04417  -  {dmy((adm + timedelta(days=2)).isoformat())}", 12, bold=True)
        rows = [("Room rent (general ward, 2 days @ 2,500)", 5000), ("Orthopaedic surgeon fees", 6500), ("Procedure room and sedation", 4200),
                ("X-ray (2 views x 2)", 1600), ("Cast and orthopaedic supplies", 2900), ("Medicines", 1100), ("Nursing charges", 500)]
        y = b.lines(60, 142, [f"Patient: {p['name']}    UHID: SMH-2026-118342"], 11)
        for item, amt in rows:
            b.text(60, y, item, 11).text(440, y, f"Rs. {rs(amt)}", 11)
            y += 18
        b.line(60, y, 535, y)
        b.text(60, y + 18, "Total payable", 12, bold=True).text(440, y + 18, f"Rs. {rs(sum(a for _, a in rows))}", 12, bold=True)
        save(b, "hospital-bill.pdf", "HOSPITAL_BILL", "Sunrise HMS v4.2", "Hospital bill")
        lab = Pdf()
        lab.text(60, 60, "Sunrise Imaging - Radiology report", 15, bold=True)
        lab.lines(60, 100, [f"Patient: {p['name']}    Date: {dmy(adm.isoformat())}", "X-ray right wrist, AP and lateral views:",
                            "Transverse fracture of the distal radius with dorsal angulation. No intra-articular extension.",
                            "Post-reduction film: acceptable alignment in cast.", "Reported by: Dr. S. Patil, MD Radiology"], 11, 18)
        save(lab, "xray-report.pdf", "MEDICAL_REPORT", "Sunrise RIS 3.1", "X-ray report")
    elif p["key"] == "rohan":
        d = Pdf()
        d.text(60, 60, "City Care Hospital", 16, bold=True)
        d.text(60, 116, "DISCHARGE SUMMARY", 13, bold=True)
        d.lines(60, 142, [f"Patient: {p['name']}    Age/Sex: 35 / M",
                          f"Date of admission: {dmy(adm.isoformat())}    Date of discharge: {dmy((adm + timedelta(days=1)).isoformat())}",
                          "Diagnosis: Acute gastroenteritis", "Treatment: IV fluids, antiemetics. Observation for 24 hours."], 11, 18)
        save(d, "discharge-summary.pdf", "DISCHARGE_SUMMARY", "CityCare HIS 2.0", "Discharge summary")
        b = Pdf()  # the FAKE: different patient, items sum to 12,400 but total says 48,000, made in Canva
        b.text(60, 60, "City Care Hospital", 16, bold=True)
        b.text(60, 116, f"FINAL BILL  -  {dmy((adm + timedelta(days=6)).isoformat())}", 12, bold=True)
        y = b.lines(60, 142, ["Patient: Mohan Kapoor    Age/Sex: 61 / M"], 11)
        for item, amt in [("Room rent (1 day)", 3500), ("Consultation", 1500), ("Medicines", 4200), ("Lab tests", 3200)]:
            b.text(60, y, item, 11).text(440, y, f"Rs. {rs(amt)}", 11)
            y += 18
        b.line(60, y, 535, y)
        b.text(60, y + 18, "Total payable", 12, bold=True).text(440, y + 18, "Rs. 48,000", 12, bold=True)
        save(b, "hospital-bill-FAKE.pdf", "HOSPITAL_BILL", "Canva", "Hospital bill")
        r = Pdf()
        r.text(60, 60, "City Care Hospital - Prescription", 14, bold=True)
        r.lines(60, 100, [f"Patient: {p['name']}", "Rx: ORS, Ondansetron 4 mg, Probiotic", "Dr. R. Rao, MBBS"], 11, 18)
        save(r, "prescription.pdf", "MEDICAL_REPORT", "CityCare HIS 2.0", "Prescription")
    elif p["key"] == "vikram":
        d = Pdf()
        d.text(60, 60, "Ganga Ortho & Trauma Centre", 16, bold=True).text(60, 80, "Bailey Road, Patna 800001", 9)
        d.text(60, 116, "DISCHARGE SUMMARY", 13, bold=True)
        d.lines(60, 142, [f"Patient: {p['name']}    Age/Sex: 60 / M    IP No.: GHI-26-7731",
                          f"Date of admission: {dmy(adm.isoformat())}    Date of discharge: {dmy((adm + timedelta(days=8)).isoformat())}",
                          "History: road traffic accident on NH-31 (car collision), brought by ambulance. MLC No. 5517.",
                          "Diagnosis: Fracture shaft of right femur; pelvic ring fracture (stable)",
                          "Procedure: Intramedullary nailing of femur and pelvic fixation on day 1; ICU for 3 days",
                          "Post-operative course uneventful. Discharged on walker, stable."], 11, 18)
        save(d, "discharge-summary.pdf", "DISCHARGE_SUMMARY", "Ganga HIS 5.0", "Discharge summary")
        b = Pdf()
        b.text(60, 60, "Ganga Ortho & Trauma Centre", 16, bold=True)
        b.text(60, 116, f"FINAL BILL  -  Bill No. GHI/IP/7731  -  {dmy((adm + timedelta(days=8)).isoformat())}", 12, bold=True)
        rows = [("Surgeon and anaesthetist fees", 185000), ("Operation theatre charges", 98000), ("ICU (3 days)", 96000),
                ("Room rent (6 days)", 48000), ("Implants (IM nail, pelvic plates)", 152000), ("Medicines", 41000), ("Investigations (CT, X-rays)", 30000)]
        y = b.lines(60, 142, [f"Patient: {p['name']}    IP No.: GHI-26-7731"], 11)
        for item, amt in rows:
            b.text(60, y, item, 11).text(430, y, f"Rs. {rs(amt)}", 11)
            y += 18
        b.line(60, y, 535, y)
        b.text(60, y + 18, "Total payable", 12, bold=True).text(430, y + 18, f"Rs. {rs(sum(a for _, a in rows))}", 12, bold=True)
        save(b, "hospital-bill.pdf", "HOSPITAL_BILL", "Ganga HIS 5.0", "Hospital bill")
        r = Pdf()
        r.text(60, 60, "Ganga Ortho & Trauma Centre - CT report", 14, bold=True)
        r.lines(60, 100, [f"Patient: {p['name']}    Date: {dmy(adm.isoformat())}", "CT pelvis and right thigh:",
                          "Comminuted mid-shaft fracture of right femur. Undisplaced fractures of right superior and inferior pubic rami.",
                          "Dr. P. Sinha, MD Radiology"], 11, 18)
        save(r, "ct-report.pdf", "MEDICAL_REPORT", "Ganga HIS 5.0", "CT report")
    return files


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--incident", default=date.today().isoformat(), help="incident/admission date for claim documents (YYYY-MM-DD)")
    ap.add_argument("--no-registry", action="store_true", help="don't rewrite the agent's registry file (used by the seed container)")
    args = ap.parse_args()
    incident = date.fromisoformat(args.incident)
    kyc_dir = ROOT / "documents" / "kyc"
    kyc_dir.mkdir(parents=True, exist_ok=True)
    out = []
    for p in PERSONAS:
        kyc_document(p, kyc_dir)
        entry = {k: v for k, v in p.items() if k != "claim"} | {"password": PASSWORD}
        entry["kyc"] = {"type": p["kyc"]["type"], "number": p["kyc"]["number"], "file": f"kyc/{p['kyc']['file']}"}
        if "claim" in p:
            entry["claim"] = {**p["claim"], "documents": claim_docs(p, ROOT / "documents" / "claims" / p["claim"]["folder"], incident)}
        out.append(entry)
    (ROOT / "personas.json").write_text(json.dumps({"generatedFor": incident.isoformat(), "password": PASSWORD, "personas": out}, indent=2))
    reg = {"description": "SIMULATED industry fraud registry (like an insurance information bureau). Keyed by sha256('TYPE:NUMBER'), "
                          "the same hash customer-service stores, so raw ID numbers are never shared. Sample data only.",
           "records": {kyc_hash(p["kyc"]["type"], p["kyc"]["number"]): REGISTRY[p["key"]] for p in PERSONAS if p["key"] in REGISTRY}}
    if not args.no_registry:
        reg_path = REPO / "services" / "agent-service" / "content" / "kyc" / "industry-registry.json"
        reg_path.parent.mkdir(parents=True, exist_ok=True)
        reg_path.write_text(json.dumps(reg, indent=2) + "\n")
    print(f"wrote {len(PERSONAS)} KYC documents, claim documents for {sum(1 for p in PERSONAS if 'claim' in p)} personas, "
          f"registry with {len(reg['records'])} identities")


if __name__ == "__main__":
    main()
