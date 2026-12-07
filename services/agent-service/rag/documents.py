"""Document indexer: document-service PDFs (Azure Blob Storage) → Qdrant.

    document.published ─▶ download the PDF through the API gateway (document-service enforces access)
                       ─▶ extract text ─▶ chunk by numbered section ─▶ embed ─▶ upsert with access metadata
                       ─▶ delete chunks of older versions

The agent never touches Blob Storage directly: the container belongs to document-service
(database-per-service). Re-delivery is harmless: chunk ids are uuid5(documentId, version, index).
"""
from __future__ import annotations

import asyncio
import logging
import uuid
from typing import Any, Callable

from app.auth import Principal, system_principal
from harness.tools import Gateway

from .pdf import chunk_pdf_text, extract_pages
from .store import PRIVATE, PUBLIC

log = logging.getLogger("agent.documents")


def chunks_for_document(meta: dict[str, Any], pages: list[str]) -> list[dict]:
    """Pure: document metadata + extracted pages → chunk payloads (unit-tested)."""
    visibility = PUBLIC if meta.get("visibility") == "PUBLIC" else PRIVATE
    if visibility == PRIVATE and not meta.get("ownerId"):
        raise ValueError(f"private document {meta.get('documentId')} has no owner — refusing to index")
    title = meta.get("title") or meta.get("docKey") or "Document"
    doc_id, version = meta["documentId"], int(meta["version"])
    out = []
    for i, sec in enumerate(chunk_pdf_text(pages)):
        out.append({
            "id": str(uuid.uuid5(uuid.NAMESPACE_URL, f"doc:{doc_id}:v{version}:{i}")),
            "source": title,
            "heading": sec["heading"],
            "text": f"{title} — {sec['heading']}\n{sec['text']}",
            "visibility": visibility,
            "owner_id": meta.get("ownerId") if visibility == PRIVATE else None,
            "doc_id": doc_id,
            "version": version,
            "doc_type": meta.get("docType"),
            "product_code": meta.get("productCode"),
            "policy_number": meta.get("policyNumber"),
            "claim_number": meta.get("claimNumber"),
        })
    return out


class DocumentIndexer:
    def __init__(self, store, gateway: Gateway, principal_factory: Callable[[], Principal] = system_principal):
        self.store = store
        self.gateway = gateway
        self.principal_factory = principal_factory

    async def index(self, meta: dict[str, Any]) -> int:
        doc_id, version = meta["documentId"], int(meta["version"])
        if meta.get("docType") == "KYC_DOCUMENT":
            return 0  # identity documents are never searchable
        if (meta.get("contentType") or "application/pdf") != "application/pdf":
            return 0  # photos etc. have no text layer; the claim assessor lists them as evidence instead
        if self.store.has_doc(doc_id, version):
            return 0  # already indexed (duplicate delivery / backfill overlap)
        pdf = await self.gateway.download(self.principal_factory(), f"/documents/{doc_id}/download")
        pages = await asyncio.to_thread(extract_pages, pdf)
        chunks = chunks_for_document(meta, pages)
        if not chunks:
            log.warning("no text extracted from document %s (scanned PDF? add OCR)", doc_id)
            return 0

        def _write():
            self.store.delete_doc(doc_id)  # retire every older version of this document
            self.store.upsert(chunks)

        await asyncio.to_thread(_write)
        log.info("indexed document %s v%s (%s, %d chunks)", doc_id, version, meta.get("docType"), len(chunks))
        return len(chunks)

    async def handle_event(self, evt: dict[str, Any]) -> None:
        if evt.get("type") == "document.published":
            await self.index(evt["data"])

    async def backfill(self) -> int:
        """Index every document document-service knows about that isn't in the vector store yet
        (covers events published before this service's queue existed)."""
        total, offset = 0, 0
        while True:
            page = await self.gateway.call(self.principal_factory(), "GET", "/documents", params={"limit": 100, "offset": offset})
            for d in page.get("items", []):
                meta = {"documentId": d["id"], **{k: d.get(k) for k in ("docKey", "version", "docType", "title", "visibility", "ownerId",
                                                                        "productCode", "policyNumber", "claimNumber")}}
                try:
                    total += await self.index(meta)
                except Exception:
                    log.warning("backfill failed for document %s", d.get("id"), exc_info=True)
            offset += len(page.get("items", []))
            if not page.get("items") or offset >= page.get("total", 0):
                return total
