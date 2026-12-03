"""CLI: python -m rag.ingest — (re)index knowledge/*.md into the vector store."""
from app.config import settings

from .embeddings import get_embedder
from .store import build_store, ingest_dir

if __name__ == "__main__":
    store = build_store(settings.qdrant_url, settings.qdrant_collection, get_embedder(settings.embeddings_provider))
    n = ingest_dir(store, settings.knowledge_dir)
    print(f"Indexed {n} chunks into {type(store).__name__}")
