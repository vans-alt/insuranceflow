"""PDF → citable chunks.

1. Section mode — document-service renders every section as its own line "N. Heading"
   (services/document-service/src/render.js), so sections are recovered reliably. Headings must be numbered
   consecutively (1, 2, 3 …) so a stray "4. something" inside a paragraph is not mistaken for a new section.
2. Page mode (fallback) — any other PDF (your own uploaded documents): text is split per page into ~1,800-char
   pieces on sentence boundaries, cited as "Page N". Used when fewer than two sections are found and they cover < half of the text.
Scanned (image-only) PDFs have no text layer → no chunks; they need OCR first.
"""
from __future__ import annotations

import io
import re

HEADING = re.compile(r"^(\d{1,2})\.\s+(\S.{1,90})$")
NOISE = re.compile(r"^(InsureFlow demo document|Page \d+ of \d+)")
MAX_CHARS = 1800  # long sections are split on sentence boundaries


def extract_pages(pdf_bytes: bytes) -> list[str]:
    from pypdf import PdfReader  # imported lazily: only the indexer needs it

    return [page.extract_text() or "" for page in PdfReader(io.BytesIO(pdf_bytes)).pages]


def _split(text: str) -> list[str]:
    if len(text) <= MAX_CHARS:
        return [text]
    parts, cur = [], ""
    for sentence in re.split(r"(?<=[.!?])\s+", text):
        if cur and len(cur) + len(sentence) > MAX_CHARS:
            parts.append(cur.strip())
            cur = ""
        cur += sentence + " "
    if cur.strip():
        parts.append(cur.strip())
    return parts


def _clean(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()


def chunk_by_page(pages: list[str]) -> list[dict]:
    out = []
    for n, page in enumerate(pages, start=1):
        lines = [l.strip() for l in page.splitlines() if l.strip() and not NOISE.match(l.strip())]
        body = _clean(" ".join(lines))
        if len(body) < 40:
            continue
        pieces = _split(body)
        for i, piece in enumerate(pieces):
            out.append({"heading": f"Page {n}" if len(pieces) == 1 else f"Page {n} (part {i + 1})", "text": piece})
    return out


def chunk_pdf_text(pages: list[str]) -> list[dict]:
    """Return [{heading, text}] — numbered sections when the PDF has them, otherwise page-based pieces."""
    sections = chunk_by_section(pages)
    total = len(_clean(" ".join(pages)))
    covered = sum(len(s["text"]) + len(s["heading"]) for s in sections)
    # our own layout always has several numbered sections; a single stray "1." line only counts if it carries the text
    if len(sections) >= 2 or (sections and covered >= 0.5 * total):
        return sections
    return chunk_by_page(pages)


def chunk_by_section(pages: list[str]) -> list[dict]:
    """One entry per consecutively numbered section (split further if very long)."""
    sections: list[dict] = []
    expected = 1
    for page in pages:
        for raw in page.splitlines():
            line = raw.strip()
            if not line or NOISE.match(line):
                continue
            m = HEADING.match(line)
            if m and int(m.group(1)) == expected:
                sections.append({"heading": m.group(2).strip(), "lines": []})
                expected += 1
            elif sections:
                sections[-1]["lines"].append(line)
            # lines before section 1 (brand, title, subtitle) are dropped: the title is stored separately
    out = []
    for s in sections:
        body = re.sub(r"\s+", " ", " ".join(s["lines"])).strip()
        if not body:
            continue
        for i, piece in enumerate(_split(body)):
            out.append({"heading": s["heading"] if i == 0 else f"{s['heading']} (cont.)", "text": piece})
    return out
