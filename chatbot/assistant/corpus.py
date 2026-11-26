"""The assistant's corpus: top-level `docs/*.md` plus `assistant/faq.md`, split into chunks by heading.

What is in it, and why:
- `docs/*.md` at the repo root, top level only, so `docs/superpowers/**` (plans, specs) and `docs/eval/**`
  (eval reports) are never read.
- Minus `EXCLUDED_DOCS`. The assistant serves riders, who ask how to use the app, not how to build or run it.
  DESIGN (UI tokens), DEPLOYMENT (servers, secrets) and DEVELOPMENT (local setup, conventions) would only
  produce answers a rider can't use. API.md is excluded too, by measurement: on the 15 in-scope golden
  questions BM25 hit@4 is 15/15 with or without it (hit@1 14/15 vs 13/15, one case where both top chunks
  answer the question), while its endpoint sections took 23 of the 60 top-4 slots, i.e. sources like
  "POST /api/pool-rides/:id/cancel" shown to riders. The rider-facing facts it holds (holds, refunds, incident
  expiry) are in the FAQ.
- `faq.md`: short rider Q&As written from the app's actual behaviour.

A chunk is the text under one `#`, `##` or `###` heading (lines inside code fences are never headings). The text
before the first `##` is a chunk headed by the document title. Sections with no body are dropped.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path

REPO_DIR = Path(__file__).resolve().parents[2]
DOCS_DIR = REPO_DIR / "docs"
FAQ_PATH = Path(__file__).resolve().with_name("faq.md")
FAQ_LABEL = "chatbot/assistant/faq.md"

# Developer docs (see the module docstring) and the API reference (measured: worse retrieval with it).
EXCLUDED_DOCS: frozenset[str] = frozenset({"DESIGN.md", "DEPLOYMENT.md", "DEVELOPMENT.md", "API.md"})

_HEADING = re.compile(r"^(#{1,3})\s+(.+?)\s*#*\s*$")
_FENCE = re.compile(r"^\s*(```|~~~)")


@dataclass(frozen=True)
class Chunk:
    id: str
    title: str  # the document's first H1
    path: str  # repo-relative, forward slashes
    heading: str
    text: str  # the body under the heading (without the heading line)


def _clean_heading(raw: str) -> str:
    return raw.replace("`", "").strip()


def _slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-") or "section"


def split_markdown(markdown: str, path: str) -> list[Chunk]:
    title: str | None = None
    sections: list[tuple[str | None, list[str]]] = [(None, [])]  # (heading, body lines); None = before any heading
    in_fence = False
    for line in markdown.splitlines():
        if _FENCE.match(line):
            in_fence = not in_fence
        m = None if in_fence else _HEADING.match(line)
        if m:
            heading = _clean_heading(m.group(2))
            if title is None and len(m.group(1)) == 1:
                title = heading
                continue  # the title's own intro lands in the pre-heading section
            sections.append((heading, []))
        else:
            sections[-1][1].append(line)

    title = title or Path(path).stem
    chunks: list[Chunk] = []
    seen: dict[str, int] = {}
    for heading, lines in sections:
        body = "\n".join(lines).strip()
        if not body:
            continue
        heading = heading or title
        slug = _slug(heading)
        seen[slug] = seen.get(slug, 0) + 1
        cid = f"{path}#{slug}" + (f"-{seen[slug]}" if seen[slug] > 1 else "")
        chunks.append(Chunk(id=cid, title=title, path=path, heading=heading, text=body))
    return chunks


def load_corpus(docs_dir: Path = DOCS_DIR, faq_path: Path = FAQ_PATH, root: Path = REPO_DIR,
                exclude: frozenset[str] | set[str] = EXCLUDED_DOCS) -> list[Chunk]:
    """Missing `docs_dir` (e.g. the chatbot Docker image, whose build context is `chatbot/` only) -> FAQ only."""
    files = sorted(p for p in docs_dir.glob("*.md") if p.is_file() and p.name not in exclude)
    if faq_path.is_file():
        files.append(faq_path)
    chunks: list[Chunk] = []
    for f in files:
        chunks.extend(split_markdown(f.read_text(encoding="utf-8"), _label(f, root)))
    return chunks


def _label(path: Path, root: Path) -> str:
    if path.resolve() == FAQ_PATH:
        return FAQ_LABEL  # stable even when the repo root isn't where it is in a checkout
    try:
        return path.resolve().relative_to(root.resolve()).as_posix()
    except ValueError:
        return path.name
