"""BM25 over the assistant's corpus. No embeddings service: `rank-bm25` on lowercase word tokens.

Tokens are lowercase `[a-z0-9]+` words, minus a short English stop-word list, with a crude suffix stemmer
("cancelling" / "cancelled" / "cancels" -> "cancel") so a question and a doc that word the same thing
differently still meet. Each chunk is indexed as title + heading + body, with the heading counted twice (in the
FAQ the heading names the topic).

`MIN_SCORE` is the "is anything here relevant at all" cut. BM25 scores are unnormalised and depend on the
corpus, so the value was chosen on the assistant golden set (`evals/assistant_golden.jsonl`): the lowest top
score among the 15 in-scope questions is 5.9 and the highest among the 5 off-topic ones is 3.2, so 4.0 sits in the
gap, nearer the off-topic side (a borderline real question should reach the LLM rather than get "I don't know").
Injections score higher (they reuse app words) and are left to the LLM's refusal. Re-check the value with the
golden set whenever the corpus changes a lot.
"""
from __future__ import annotations

import re
from functools import lru_cache

from rank_bm25 import BM25Okapi

from assistant.corpus import Chunk, load_corpus

MIN_SCORE = 4.0
DEFAULT_K = 4

_WORD = re.compile(r"[a-z0-9]+")
_STOP = frozenset("""
a about an and are as at be by can could do does did for from get got has have how i if in into is it its me my
of on or please so than that the then there these this to was we what when where which who why will with you your
""".split())


def _stem(word: str) -> str:
    if len(word) <= 4:
        return word
    if word.endswith("ies"):
        return word[:-3] + "y"
    if word.endswith(("ses", "xes", "zes", "ches", "shes")):
        return word[:-2]
    if word.endswith("s") and not word.endswith("ss"):
        return word[:-1]
    for suffix in ("ing", "ed"):
        if len(word) > len(suffix) + 3 and word.endswith(suffix):
            word = word[: -len(suffix)]
            break
    if len(word) > 4 and word[-1] == word[-2] and word[-1] not in "s":  # cancell -> cancel
        word = word[:-1]
    return word


def tokenize(text: str) -> list[str]:
    return [_stem(w) for w in _WORD.findall(text.lower()) if w not in _STOP]


class Retriever:
    def __init__(self, chunks: list[Chunk]):
        self.chunks = list(chunks)
        docs = [tokenize(f"{c.title} {c.heading} {c.heading} {c.text}") for c in self.chunks]
        self._bm25 = BM25Okapi(docs)

    def search(self, query: str, k: int = DEFAULT_K) -> list[tuple[Chunk, float]]:
        """Top `k` chunks with a positive score, best first."""
        tokens = tokenize(query)
        if not tokens or not self.chunks:
            return []
        scores = self._bm25.get_scores(tokens)
        ranked = sorted(range(len(self.chunks)), key=lambda i: scores[i], reverse=True)
        return [(self.chunks[i], float(scores[i])) for i in ranked[:k] if scores[i] > 0]


@lru_cache(maxsize=1)
def default_retriever() -> Retriever:
    return Retriever(load_corpus())


def search(query: str, k: int = DEFAULT_K) -> list[tuple[Chunk, float]]:
    return default_retriever().search(query, k)
