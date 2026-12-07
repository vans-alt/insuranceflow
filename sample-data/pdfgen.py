"""Tiny dependency-free PDF writer for the sample documents (text lines + boxes + document metadata).

Real PDFs with a real text layer, so pypdf (the agent's extractor) reads them exactly like a scanned-then-OCR'd
or digitally issued document. The /Producer metadata is set per document — that is how the "edited with
Photoshop/Canva" fakes are made detectable.
"""
from __future__ import annotations

from datetime import datetime


def _esc(s: str) -> str:
    return s.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)").encode("latin-1", "replace").decode("latin-1")


class Pdf:
    def __init__(self, width: int = 595, height: int = 842):
        self.w, self.h = width, height
        self.ops: list[str] = []

    def text(self, x: float, y: float, s: str, size: int = 11, bold: bool = False, color=(0, 0, 0)) -> "Pdf":
        r, g, b = color
        self.ops.append(f"BT {r} {g} {b} rg /{'F2' if bold else 'F1'} {size} Tf {x} {self.h - y} Td ({_esc(s)}) Tj ET")
        return self

    def rect(self, x: float, y: float, w: float, h: float, fill=None, stroke=(0.6, 0.6, 0.6)) -> "Pdf":
        parts = []
        if fill:
            parts.append(f"{fill[0]} {fill[1]} {fill[2]} rg")
        parts.append(f"{stroke[0]} {stroke[1]} {stroke[2]} RG 0.8 w {x} {self.h - y - h} {w} {h} re {'B' if fill else 'S'}")
        self.ops.append(" ".join(parts))
        return self

    def line(self, x1: float, y1: float, x2: float, y2: float) -> "Pdf":
        self.ops.append(f"0.7 0.7 0.7 RG 0.6 w {x1} {self.h - y1} m {x2} {self.h - y2} l S")
        return self

    def lines(self, x: float, y: float, rows: list[str], size: int = 11, gap: int = 16) -> float:
        for r in rows:
            self.text(x, y, r, size)
            y += gap
        return y

    def save(self, path: str, *, title: str, producer: str, creator: str | None = None,
             created: datetime | None = None, modified: datetime | None = None) -> None:
        def d(dt: datetime) -> str:
            return dt.strftime("D:%Y%m%d%H%M%S+05'30'")

        created = created or datetime.now()
        content = "\n".join(self.ops).encode("latin-1", "replace")
        objs = [
            b"<< /Type /Catalog /Pages 2 0 R >>",
            b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
            f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {self.w} {self.h}] /Contents 4 0 R "
            f"/Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >>".encode(),
            b"<< /Length " + str(len(content)).encode() + b" >>\nstream\n" + content + b"\nendstream",
            b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
            b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>",
            (f"<< /Title ({_esc(title)}) /Producer ({_esc(producer)}) /Creator ({_esc(creator or producer)}) "
             f"/CreationDate ({d(created)}) /ModDate ({d(modified or created)}) >>").encode(),
        ]
        out = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
        offsets = []
        for i, o in enumerate(objs, 1):
            offsets.append(len(out))
            out += f"{i} 0 obj\n".encode() + o + b"\nendobj\n"
        xref = len(out)
        out += f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode()
        out += b"".join(f"{o:010d} 00000 n \n".encode() for o in offsets)
        out += f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R /Info 7 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
        with open(path, "wb") as f:
            f.write(out)
