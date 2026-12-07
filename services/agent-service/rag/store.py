"""Knowledge store: Qdrant in production, in-memory fallback for tests or when Qdrant is down.

Every chunk carries access metadata, and every search applies it INSIDE the vector query:
    visibility = "public"   → product wordings, FAQs, claims process (anyone)
    visibility = "private"  → a customer's own policy schedule / claim letters (owner_id = their user id)
A customer's search can therefore never return another customer's text, whatever the model asks for.
"""
from __future__ import annotations

import logging
import math
import re
import uuid
from pathlib import Path

from .embeddings import Embedder

log = logging.getLogger("agent.rag")

PUBLIC, PRIVATE = "public", "private"


def chunk_markdown(path: Path) -> list[dict]:
    """Split on '## ' headings — each section is a self-contained, citable chunk."""
    text = path.read_text(encoding="utf-8")
    title = next((l[2:].strip() for l in text.splitlines() if l.startswith("# ")), path.stem)
    parts = re.split(r"\n(?=## )", text)
    chunks = []
    for part in parts:
        heading = part.splitlines()[0].lstrip("# ").strip() if part.strip() else title
        body = part.strip()
        if len(body) < 40:
            continue
        chunks.append({
            "id": str(uuid.uuid5(uuid.NAMESPACE_URL, f"{path.name}#{heading}")),
            "source": path.name,
            "heading": heading,
            "text": f"{title} — {body}",
            "visibility": PUBLIC,
            "doc_id": f"kb:{path.name}",
        })
    return chunks


def _visible(chunk: dict, owner_id: str | None, include_public: bool) -> bool:
    if chunk.get("visibility", PUBLIC) == PUBLIC:
        return include_public
    return owner_id is not None and chunk.get("owner_id") == owner_id


class InMemoryStore:
    def __init__(self, embedder: Embedder):
        self.embedder = embedder
        self.items: list[tuple[list[float], dict]] = []

    def count(self) -> int:
        return len(self.items)

    def upsert(self, chunks: list[dict]) -> None:
        ids = {c["id"] for c in chunks}
        self.items = [i for i in self.items if i[1]["id"] not in ids]
        for vec, c in zip(self.embedder.embed([c["text"] for c in chunks]), chunks):
            self.items.append((vec, c))

    def delete_doc(self, doc_id: str) -> None:
        self.items = [i for i in self.items if i[1].get("doc_id") != doc_id]

    def has_doc(self, doc_id: str, version: int) -> bool:
        return any(c.get("doc_id") == doc_id and c.get("version") == version for _, c in self.items)

    def search(self, query: str, k: int, owner_id: str | None = None, include_public: bool = True,
               doc_id: str | None = None) -> list[dict]:
        q = self.embedder.embed([query])[0]
        qn = math.sqrt(sum(x * x for x in q)) or 1
        scored = [
            (sum(a * b for a, b in zip(q, v)) / (qn * (math.sqrt(sum(x * x for x in v)) or 1)), c)
            for v, c in self.items if _visible(c, owner_id, include_public) and (doc_id is None or c.get("doc_id") == doc_id)
        ]
        scored.sort(key=lambda x: x[0], reverse=True)
        return [{**c, "score": s} for s, c in scored[:k]]


class QdrantStore:
    def __init__(self, url: str, collection: str, embedder: Embedder):
        from qdrant_client import QdrantClient
        from qdrant_client.models import Distance, PayloadSchemaType, VectorParams

        self.client = QdrantClient(url=url, timeout=5)
        self.collection = collection
        self.embedder = embedder
        if not self.client.collection_exists(collection):
            self.client.create_collection(collection, vectors_config=VectorParams(size=embedder.dim, distance=Distance.COSINE))
            for field in ("visibility", "owner_id", "doc_id"):  # indexed → filtered search stays fast
                self.client.create_payload_index(collection, field_name=field, field_schema=PayloadSchemaType.KEYWORD)

    def count(self) -> int:
        return self.client.count(self.collection).count

    def upsert(self, chunks: list[dict]) -> None:
        from qdrant_client.models import PointStruct

        vecs = self.embedder.embed([c["text"] for c in chunks])
        self.client.upsert(self.collection, points=[PointStruct(id=c["id"], vector=v, payload=c) for c, v in zip(chunks, vecs)])

    @staticmethod
    def _match(key: str, value):
        from qdrant_client.models import FieldCondition, MatchValue

        return FieldCondition(key=key, match=MatchValue(value=value))

    def delete_doc(self, doc_id: str) -> None:
        from qdrant_client.models import Filter, FilterSelector

        self.client.delete(self.collection, points_selector=FilterSelector(filter=Filter(must=[self._match("doc_id", doc_id)])))

    def has_doc(self, doc_id: str, version: int) -> bool:
        from qdrant_client.models import Filter

        flt = Filter(must=[self._match("doc_id", doc_id), self._match("version", version)])
        return self.client.count(self.collection, count_filter=flt, exact=True).count > 0

    def search(self, query: str, k: int, owner_id: str | None = None, include_public: bool = True,
               doc_id: str | None = None) -> list[dict]:
        """`doc_id` narrows the search to one document (e.g. "kb:kyc-rules.md") — applied inside the vector query."""
        from qdrant_client.models import Filter

        should = []
        if include_public:
            should.append(self._match("visibility", PUBLIC))
        if owner_id:
            should.append(Filter(must=[self._match("visibility", PRIVATE), self._match("owner_id", owner_id)]))
        if not should:
            return []
        flt = Filter(should=should, must=[self._match("doc_id", doc_id)]) if doc_id else Filter(should=should)
        res = self.client.query_points(self.collection, query=self.embedder.embed([query])[0], limit=k,
                                       with_payload=True, query_filter=flt)
        return [{**p.payload, "score": p.score} for p in res.points]


def build_store(qdrant_url: str, collection: str, embedder: Embedder):
    if qdrant_url:
        try:
            return QdrantStore(qdrant_url, collection, embedder)
        except Exception as exc:
            log.warning("Qdrant unavailable (%s) — using in-memory knowledge store", exc)
    return InMemoryStore(embedder)


def ingest_dir(store, knowledge_dir: Path) -> int:
    chunks = [c for p in sorted(knowledge_dir.glob("*.md")) for c in chunk_markdown(p)]
    if chunks:
        store.upsert(chunks)
    return len(chunks)
