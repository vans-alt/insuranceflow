"""Test doubles: a scripted fake model and an httpx MockTransport standing in for the API gateway."""
from __future__ import annotations

import json
from types import SimpleNamespace

import httpx
import pytest

from app.auth import Principal
from app.config import settings
from harness.context import ContextBuilder
from harness.guardrails import Guardrails
from harness.loop import AgentHarness
from harness.memory import SessionStore
from harness.tools import Gateway, ToolRegistry, build_tools
from rag.embeddings import HashEmbedder
from rag.store import InMemoryStore, ingest_dir


# Product wordings now live in document-service (rendered to PDF → Blob → indexed). Tests index the same
# markdown sources directly as PUBLIC chunks so coverage questions still have something to retrieve.
WORDINGS_DIR = settings.knowledge_dir.parent.parent / "document-service" / "content" / "wordings"


def text(t):
    return SimpleNamespace(type="text", text=t)


def tool_use(name, args, id="tu_1"):
    return SimpleNamespace(type="tool_use", id=id, name=name, input=args)


def response(*blocks, stop="end_turn"):
    return SimpleNamespace(content=list(blocks), stop_reason=stop, usage=SimpleNamespace(input_tokens=100, output_tokens=20))


class FakeModel:
    """Returns pre-scripted responses and records every request it receives."""

    def __init__(self, script):
        self.script = list(script)
        self.requests = []
        self.messages = self

    async def create(self, **kwargs):
        self.requests.append(kwargs)
        return self.script.pop(0) if self.script else response(text("ok"))


class GatewayRecorder:
    def __init__(self):
        self.calls = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.calls.append((request.method, request.url.path, request.headers.get("authorization")))
        if request.url.path.endswith("/policies") and request.method == "GET":
            return httpx.Response(200, json={"items": [{"id": "p1", "policyNumber": "POL-HEALTH-2026-123456", "status": "ACTIVE"}]})
        if request.url.path.endswith("/claims") and request.method == "POST":
            return httpx.Response(201, json={"id": "c1", "claimNumber": "CLM-2026-1234567", "status": "SUBMITTED"})
        if request.url.path.endswith("/documents") and request.method == "GET":
            return httpx.Response(200, json={"items": [{"id": "d1", "title": "Policy schedule POL-HEALTH-2026-123456", "docType": "POLICY_SCHEDULE",
                                                        "version": 1, "policyNumber": "POL-HEALTH-2026-123456"}], "total": 1})
        return httpx.Response(200, json={"ok": True})


CLIENT = Principal(id="u-client", role="CLIENT", email="c@x.io", name="Asha", token="client-token")
ADMIN = Principal(id="u-admin", role="ADMIN", email="a@x.io", name="Ops", token="admin-token")


@pytest.fixture
def store():
    s = InMemoryStore(HashEmbedder())
    ingest_dir(s, settings.knowledge_dir)
    if WORDINGS_DIR.exists():
        ingest_dir(s, WORDINGS_DIR)
    return s


@pytest.fixture
def gw_recorder():
    return GatewayRecorder()


@pytest.fixture
def make_harness(store, gw_recorder):
    def _make(script):
        model = FakeModel(script)
        h = AgentHarness(
            settings=settings,
            client=model,
            registry=ToolRegistry(build_tools(lambda q, owner_id=None, include_public=True: store.search(q, 3, owner_id, include_public))),
            memory=SessionStore(":memory:"),
            context=ContextBuilder(settings.prompts_dir, store.search, settings.context_char_budget, 3, 0.0),
            guard=Guardrails(),
            gateway=Gateway("http://gateway/api", transport=httpx.MockTransport(gw_recorder.handler)),
        )
        return h, model

    return _make


def make_pdf(lines: list[str]) -> bytes:
    """Smallest valid one-page PDF (Helvetica, one text line per entry) — lets tests exercise real PDF parsing."""
    esc = lambda t: t.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
    content = "BT /F1 11 Tf 50 800 Td 14 TL " + " ".join(f"({esc(l)}) Tj T*" for l in lines) + " ET"
    objs = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
        f"<< /Length {len(content)} >>\nstream\n{content}\nendstream",
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    ]
    out, offsets = b"%PDF-1.4\n", []
    for i, o in enumerate(objs, 1):
        offsets.append(len(out))
        out += f"{i} 0 obj\n{o}\nendobj\n".encode("latin-1")
    xref = len(out)
    out += f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode() + b"".join(f"{o:010d} 00000 n \n".encode() for o in offsets)
    out += f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    return out


__all__ = ["text", "tool_use", "response", "CLIENT", "ADMIN", "json", "make_pdf", "WORDINGS_DIR"]
