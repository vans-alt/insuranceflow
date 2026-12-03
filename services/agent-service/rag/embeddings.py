"""Embedding providers.

fastembed — local ONNX model (BAAI/bge-small-en-v1.5, 384-d). No API key; downloaded on first use.
hash      — deterministic hashed bag-of-words. Zero dependencies; used for tests/offline dev.
"""
from __future__ import annotations

import hashlib
import math
import re
from typing import Protocol


class Embedder(Protocol):
    dim: int

    def embed(self, texts: list[str]) -> list[list[float]]: ...


class HashEmbedder:
    dim = 384
    _tok = re.compile(r"[a-z0-9]+")

    def embed(self, texts: list[str]) -> list[list[float]]:
        out = []
        for t in texts:
            v = [0.0] * self.dim
            words = self._tok.findall(t.lower())
            grams = words + [f"{a}_{b}" for a, b in zip(words, words[1:])]
            for g in grams:
                h = int(hashlib.md5(g.encode()).hexdigest(), 16)
                v[h % self.dim] += 1.0 if (h >> 8) & 1 else -1.0
            n = math.sqrt(sum(x * x for x in v)) or 1.0
            out.append([x / n for x in v])
        return out


class FastEmbedder:
    def __init__(self, model: str = "BAAI/bge-small-en-v1.5"):
        from fastembed import TextEmbedding  # heavy import, only when selected

        self._m = TextEmbedding(model_name=model)
        self.dim = 384

    def embed(self, texts: list[str]) -> list[list[float]]:
        return [v.tolist() for v in self._m.embed(texts)]


def get_embedder(provider: str) -> Embedder:
    if provider == "fastembed":
        try:
            return FastEmbedder()
        except Exception:  # model download failed / offline → degrade gracefully
            return HashEmbedder()
    return HashEmbedder()
