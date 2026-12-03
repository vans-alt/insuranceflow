"""PDF RAG: document-service PDFs → chunks with access metadata → owner-filtered retrieval."""
import httpx
import pytest
from conftest import ADMIN, CLIENT, make_pdf, response, text, tool_use

from app.auth import Principal
from app.config import settings
from harness.context import ContextBuilder
from harness.tools import Gateway
from rag.documents import DocumentIndexer, chunks_for_document
from rag.embeddings import HashEmbedder
from rag.pdf import chunk_pdf_text
from rag.store import InMemoryStore

SCHEDULE_LINES = [
    "InsureFlow", "Policy schedule POL-MOTOR-2026-482913", "Motor Secure | Status: ACTIVE",
    "1. Policy details", "Policy number: POL-MOTOR-2026-482913", "Sum insured: Rs. 6,50,000",
    "2. Insured details", "Registration Number: KA01AB1234", "Vehicle Year: 2022",
    "3. Nominees", "Ravi Rao (Spouse) - 100%",
    "InsureFlow demo document - illustrative terms, not a real insurance contract.  Page 1 of 1",
]
META = {"documentId": "11111111-1111-1111-1111-111111111111", "version": 1, "docType": "POLICY_SCHEDULE",
        "title": "Policy schedule POL-MOTOR-2026-482913", "visibility": "PRIVATE", "ownerId": CLIENT.id,
        "policyNumber": "POL-MOTOR-2026-482913"}
OTHER = Principal(id="u-someone-else", role="CLIENT", email="o@x.io", name="Other", token="other-token")


def test_chunker_splits_on_consecutive_numbered_headings_only():
    pages = ["Title\n1. Cover\nText one.\n4. not a heading because 2 is expected\n2. Exclusions\nText two.\nPage 1 of 2",
             "3. Claims\nText three."]
    chunks = chunk_pdf_text(pages)
    assert [c["heading"] for c in chunks] == ["Cover", "Exclusions", "Claims"]
    assert "not a heading" in chunks[0]["text"] and "Page 1" not in chunks[1]["text"]


def test_private_document_requires_owner_and_gets_stable_ids():
    with pytest.raises(ValueError):
        chunks_for_document({**META, "ownerId": None}, ["1. Policy details\nx"])
    a = chunks_for_document(META, ["1. Policy details\nPolicy number: X"])
    b = chunks_for_document(META, ["1. Policy details\nPolicy number: X"])
    assert a[0]["id"] == b[0]["id"] and a[0]["visibility"] == "private" and a[0]["owner_id"] == CLIENT.id


def _store_with_schedule():
    s = InMemoryStore(HashEmbedder())
    s.upsert(chunks_for_document(META, ["\n".join(SCHEDULE_LINES)]))
    return s


def test_private_chunks_are_only_visible_to_their_owner():
    s = _store_with_schedule()
    q = "registration number of my car"
    assert any(h["doc_id"] == META["documentId"] for h in s.search(q, 5, owner_id=CLIENT.id))
    assert not any(h["doc_id"] == META["documentId"] for h in s.search(q, 5, owner_id=OTHER.id))
    assert not any(h["doc_id"] == META["documentId"] for h in s.search(q, 5))  # admin / anonymous: public only
    assert all(h["visibility"] == "private" for h in s.search(q, 5, owner_id=CLIENT.id, include_public=False))


async def test_indexer_downloads_once_and_replaces_old_versions():
    calls = []

    def gw(req: httpx.Request):
        calls.append((req.url.path, req.headers["authorization"]))
        return httpx.Response(200, content=make_pdf(SCHEDULE_LINES), headers={"content-type": "application/pdf"})

    store = InMemoryStore(HashEmbedder())
    svc = Principal(id="svc:agent-service", role="ADMIN", email="", name="agent-service", token="svc-token")
    idx = DocumentIndexer(store, Gateway("http://gateway/api", transport=httpx.MockTransport(gw)), lambda: svc)

    assert await idx.index(META) == 3
    assert calls == [(f"/api/documents/{META['documentId']}/download", "Bearer svc-token")]
    assert await idx.index(META) == 0 and len(calls) == 1  # duplicate delivery: no re-download

    await idx.handle_event({"type": "document.published", "data": {**META, "version": 2}})
    versions = {c["version"] for _, c in store.items}
    assert versions == {2}  # v1 chunks retired


async def test_customer_context_includes_own_documents_but_admin_context_does_not():
    s = _store_with_schedule()
    cb = ContextBuilder(settings.prompts_dir, s.search, 50_000, 5, 0.0)
    assert any(src["source"] == META["title"] for src in cb.build(CLIENT, "what is my vehicle registration number?").sources)
    assert not any(src["source"] == META["title"] for src in cb.build(OTHER, "what is my vehicle registration number?").sources)
    assert not any(src["source"] == META["title"] for src in cb.build(ADMIN, "vehicle registration number").sources)


async def test_document_tools_are_role_scoped(make_harness, gw_recorder):
    h, model = make_harness([response(text("hi")), response(text("hi"))])
    await h.run(CLIENT, None, "hello")
    await h.run(ADMIN, None, "hello")
    client_tools = {t["name"] for t in model.requests[0]["tools"]}
    admin_tools = {t["name"] for t in model.requests[1]["tools"]}
    assert "list_my_documents" in client_tools and "search_customer_documents" not in client_tools
    assert {"search_customer_documents", "list_customer_documents"} <= admin_tools and "list_my_documents" not in admin_tools


async def test_list_my_documents_uses_the_customers_token(make_harness, gw_recorder):
    h, _ = make_harness([response(tool_use("list_my_documents", {}), stop="tool_use"), response(text("You have 1 document."))])
    r = await h.run(CLIENT, None, "where is my policy schedule?")
    assert r.reply == "You have 1 document."
    assert gw_recorder.calls == [("GET", "/api/documents", "Bearer client-token")]


FIXTURES = __import__("pathlib").Path(__file__).parent / "fixtures"


def test_contract_with_document_service_pdf_layout():
    """PDFs rendered by document-service (tests/fixtures, regenerate with
    `node services/document-service/scripts/make-fixtures.js`) must chunk into their sections."""
    from rag.pdf import extract_pages

    wording = chunk_pdf_text(extract_pages((FIXTURES / "wording-HEALTH.pdf").read_bytes()))
    assert [c["heading"] for c in wording][:4] == ["What is covered", "Pre and post hospitalisation", "Day-care procedures", "Waiting periods"]
    assert "36 months" in next(c["text"] for c in wording if c["heading"] == "Waiting periods")
    schedule = chunk_pdf_text(extract_pages((FIXTURES / "schedule-MOTOR.pdf").read_bytes()))
    assert {"Policy details", "Insured details", "Coverage", "Nominees"} <= {c["heading"] for c in schedule}


def test_any_pdf_layout_falls_back_to_page_chunks():
    """Your own uploaded PDFs rarely use our numbered layout — they are chunked per page and cited as 'Page N'."""
    pages = ["Suraksha Motor Policy\nThis policy covers accidental damage to your vehicle. Flood damage is covered when the "
             "engine protection add-on is purchased. " * 3,
             "Exclusions\nWear and tear, drunk driving and racing are excluded. " * 3]
    chunks = chunk_pdf_text(pages)
    assert [c["heading"] for c in chunks] == ["Page 1", "Page 2"]
    assert "Flood damage" in chunks[0]["text"]


async def test_uploaded_public_pdf_is_indexed_and_visible_to_everyone():
    from rag.documents import chunks_for_document
    s = InMemoryStore(HashEmbedder())
    meta = {"documentId": "22222222-2222-2222-2222-222222222222", "version": 1, "docType": "UPLOADED_DOCUMENT",
            "title": "Company Motor Policy 2026", "visibility": "PUBLIC", "ownerId": None}
    s.upsert(chunks_for_document(meta, [make_pdf_text := "Motor cover includes roadside assistance within 50 km of the city limits. " * 4]))
    hits = s.search("roadside assistance distance", 3, owner_id=OTHER.id)
    assert hits and hits[0]["source"] == "Company Motor Policy 2026" and hits[0]["heading"] == "Page 1"
