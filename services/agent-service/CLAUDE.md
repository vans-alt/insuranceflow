# agent-service (Python / FastAPI) — Agent = Model + Harness
Load the `agent-harness` skill before changing anything here.
- Model is swappable (`LLM_PROVIDER`): Claude via `anthropic` SDK, or any OpenAI-compatible server via `harness/llm.py`
  (Groq, Ollama, **gpt-oss-20b on an Azure ML managed online endpoint**), which translates to/from the Anthropic message shape.
  Azure ML: `LLM_AZUREML_DEPLOYMENT` (header), `LLM_REASONING_EFFORT`, `LLM_TOOL_MODE=auto|native|prompted`
  (prompted = tool schemas in the prompt + ```tool_call``` parsing, for servers without native tool calling).
- Harness: `harness/` (loop, tools, context, guardrails, memory).
- RAG corpus = `knowledge/*.md` (FAQ, claims process) **+ PDFs from document-service** (policy wordings, customers'
  policy schedules and claim decision letters). `app/events.py` consumes `document.published`; `rag/documents.py`
  downloads the PDF through the gateway with a short-lived system token, `rag/pdf.py` chunks it on its `N. Heading` lines,
  and chunks are stored with `visibility` (public|private) + `owner_id`. `rag/store.py` applies that filter **inside the
  vector query**: a customer retrieves public chunks + their own; admins retrieve public only unless they call
  `search_customer_documents` for one customer. A startup backfill indexes documents published while the agent was down.
- The agent calls microservices **only through the gateway with the user's JWT** + `x-actor: ai-agent` header.
  The system token is used only to download PDFs to index and, in `app/claims.py`, to gather a claim's facts for the
  AI claim assessment (read-only GETs; it never decides — it publishes `claim.assessed`, see ADR-0005).
- Claim assessment (`app/claims.py`): triggered by `fraud.scored` and CLAIM_EVIDENCE uploads, or `POST /agent/claims/{id}/assess`.
  PII is minimised before the prompt; claimant documents are fenced as untrusted `<document>`s; `enforce()` hard rules can
  only make the verdict more cautious. Customers get only missing documents + questions.
- WRITE tools never execute in the loop — they create a pending action the user confirms via `/agent/actions/{id}/confirm`.
Tests: `EMBEDDINGS_PROVIDER=hash python -m pytest -q` (no network; `tests/fixtures/*.pdf` lock the PDF layout contract —
regenerate with `node services/document-service/scripts/make-fixtures.js`). Evals: `python -m evals.run_evals` (real model).
- Coverage (`app/coverage.py`): `/agent/policies/{id}/coverage` = policy-service coverage-check (user's token) + the
  wording clause per check from RAG (`product_code` + `POLICY_WORDING` chunks) + optional plain explanation.
- KYC rulebook: `knowledge/kyc-rules.md` is RAG-indexed; `KycRulebook.cite()` searches it with `doc_id="kb:kyc-rules.md"`
  (vector filter) and falls back to the file. KYC and claim checks are also sent as `document.validated`.
- Quote helper (`app/quotes.py`): explains a quote from the wording; never prices anything itself.
