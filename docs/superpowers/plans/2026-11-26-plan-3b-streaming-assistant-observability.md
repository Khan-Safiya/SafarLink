# Plan 3b: Streaming planner, grounded assistant, observability, repeatable evals

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Finish Phase 2 of the spec on top of Plan 3a's planner graph:
- the web planner streams the graph's progress and shows the grounded explanation and clarify questions;
- client types are generated from the AI service's schema;
- the in-app assistant answers from the project's own docs with citations instead of a hand-written prompt;
- every planner run is observable (Langfuse traces + Prometheus metrics);
- evals are repeatable in CI (recorded Google responses) and can compare models.

**Architecture:**
- **SSE.** `POST /v2/plan/stream` runs the same compiled graph with `stream(stream_mode="updates")` and emits Server-Sent Events: one `progress` event per finished node (from its trace entry), then a single `result` event carrying the `/v2/plan` body.
- **Typed response.** `PlanResponse` becomes a pydantic model, so the FastAPI OpenAPI schema is complete; `openapi-typescript` generates `client/src/types/generated/chatbot.ts`, and CI fails if it drifts.
- **Assistant.** It retrieves from `docs/*.md` and `chatbot/assistant/faq.md`, chunked by heading, with BM25 (`rank-bm25`, no embeddings service needed). The answer may only cite retrieved chunks; refusal stays LLM-decided but is checked by an eval set.
- **Observability.** Optional: Langfuse via its LangChain callback when `LANGFUSE_*` env is set; `prometheus_client` counters and histograms exposed at `GET /metrics` (no auth, no PII).
- **Cassettes.** `evals/cassette.py` wraps `MapsClient` to record (`--record`) or replay (`--replay`) Google responses keyed by request. CI replays them, so the eval needs only Groq (gated on a `GROQ_API_KEY` secret).

**Tech stack:** FastAPI `StreamingResponse` (text/event-stream), LangGraph `stream`, `rank-bm25`, `langfuse` (optional), `prometheus-client`, `openapi-typescript` (client dev dep), vitest.

**Spec:** `docs/superpowers/specs/2026-11-25-portfolio-grade-safarlink-design.md` (Phase 2: API streaming, app assistant retrieval, 5.3 evals in CI with cassettes + model comparison, 5.4 observability). Prior plan: `docs/superpowers/plans/2026-11-25-plan-3a-trip-planner-graph.md`.

## Global Constraints

- `/agent`, `/route`, `/fare`, `/buddy`, `/v2/plan` keep their current shapes. Streaming is a new endpoint.
- No PII in metrics labels or traces' metadata (no phone numbers, no Clerk ids; the query text is allowed in Langfuse only when `LANGFUSE_CAPTURE_INPUT=true`).
- Observability is off unless configured; missing keys never break startup.
- Assistant answers cite sources as `[n]` mapped to `{title, path, heading}`. With no relevant chunk (BM25 score below threshold) it says it doesn't know rather than guessing.
- No test calls Groq, Google or Langfuse. Cassette replay makes zero Google calls.
- The UI follows `docs/DESIGN.md`. The owner commits. ruff, pytest, vitest and `tsc -b` stay green.

## Review Focus

1. **The client disconnects mid-stream** → the server stops streaming without an unhandled error; the graph run isn't duplicated.
2. **A node raises mid-stream** (e.g. parse) → the stream ends with an `error` event (`{"detail": "Upstream service error: <Type>"}`), never a half `result`.
3. **The assistant is asked something the docs don't cover, or an injection** → refusal or "I don't know", no invented citation; every `[n]` it outputs refers to a returned source.
4. **A replayed cassette is missing a request** → the eval fails loudly naming the request, never silently calls Google.
5. **Generated types drift from the API** → CI fails with a diff.

---

### Task 1: Typed `PlanResponse` and `POST /v2/plan/stream` (me)

**Files:** `planner/api_models.py` (create: `PlanResponse`, `ProgressEvent`), `planner/adapters.py` (`to_plan_response` returns `PlanResponse`), `planner/graph.py` (add `stream_plan(query, ports) -> Iterator[tuple[str, dict]]` yielding `("progress", entry)` per node and `("result", state)`), `main.py` (`/v2/plan` gets `response_model=PlanResponse`; new `/v2/plan/stream`), tests `tests/planner_tests/test_stream.py`.

**SSE format:**
- `event: progress\ndata: {"node":"parse","label":"Understanding your trip","ms":..}\n\n`
- `event: result\ndata: <PlanResponse JSON>\n\n`
- on failure `event: error\ndata: {"detail":"Upstream service error: <Type>"}\n\n`

Labels:
- parse: "Understanding your trip"
- resolve_places: "Finding the places"
- fetch_candidates: "Fetching routes"
- enrich: "Checking fares and weather"
- rank: "Comparing options"
- explain: "Writing a recommendation"
- refuse / places_answer: "Answering"

- [ ] **Step 1: failing tests (fakes):**
  - a trip stream yields progress events in node order, then exactly one result;
  - a clarify stream ends after resolve_places with a result whose status is clarify;
  - a parse exception yields a single error event;
  - the `/v2/plan/stream` route returns `text/event-stream` and requires auth (401 without);
  - `/v2/plan`'s OpenAPI schema references `PlanResponse`.
- [ ] **Step 2:** implement; full suite + ruff green.
- [ ] **Step 3:** hand off: `feat(planner): typed /v2/plan and SSE progress stream`.

### Task 2: Client on the stream + generated types (me, after Task 1)

**Files:**
- `client/package.json` (dev dep `openapi-typescript`; script `gen:types` = dump schema with `python -m scripts.dump_openapi` → `openapi-typescript` → `src/types/generated/chatbot.ts`)
- `chatbot/scripts/dump_openapi.py` (writes `chatbot/openapi.json` without starting a server; dummy keys)
- `client/src/api/planStream.ts` (`streamPlan(query, onProgress, signal) -> Promise<PlanResponse>` over `fetch` + ReadableStream SSE parsing, auth header from Clerk like `chatbotAxios`)
- `client/src/pages/AiRoutePlanner.tsx`:
  - uses `streamPlan`;
  - shows a progress list while running;
  - shows the explanation as the top recommendation;
  - shows a clarify question with the input refocused;
  - keeps the existing mode tabs and fare views by adapting `PlanResponse` to the existing `Root` view through the server's `/agent` shape. Simplest: the stream's result also carries `legacy: Root` so the page can keep its rendering.
- CI client job (`gen:types` + `git diff --exit-code` on the generated file).

**Decision:** the result event includes `legacy` (the `/agent` body) so existing rendering is reused. `PlanResponse` gets an optional `legacy: dict | None` field, filled only by the stream.

- [ ] **Step 1: failing vitest tests:**
  - `streamPlan` parses progress, result and error events split across chunk boundaries;
  - abort stops reading;
  - the page shows progress labels, then the explanation;
  - a clarify result shows the question and no route cards.
- [ ] **Step 2:** implement; `tsc -b`, vite build, vitest green; `gen:types` run and committed output checked in.
- [ ] **Step 3:** hand off: `feat(client): stream planner progress, show grounded recommendation, generated API types`.

### Task 3: Grounded app assistant (agent, parallel)

**Files:**
- `chatbot/assistant/__init__.py`
- `assistant/corpus.py` (load `docs/*.md` from the repo root (path relative to this file), plus `assistant/faq.md`; split by `##`/`###` headings into chunks `{id, title, path, heading, text}`; skip `docs/superpowers/**` and `docs/eval/**`)
- `assistant/retrieve.py` (BM25 over lowercase word tokens; `search(query, k=4) -> list[(chunk, score)]`; threshold constant)
- `assistant/answer.py` (`answer(query, llm) -> {answer, topic_allowed, sources: [{n,title,path,heading}]}`): no chunk above the threshold → LLM-free "I don't have that in SafarLink's docs…" with `topic_allowed` decided by a tiny keyword/travel check (or one LLM classification call, your call; document it). Otherwise one structured LLM call with the numbered chunks and rules: cite `[n]`; only use the chunks; refuse off-topic. Post-check: drop any `[n]` not in the sources; if none remain while the answer contains factual claims, fall back to the no-answer text.
- `assistant/faq.md` (15–25 short Q&As about using the app: booking a pool seat with the test-mode payment, cancelling and refunds, shared autos, women mode, driver mode, SOS, incident reports, WhatsApp bot commands, what data is stored)
- `agents/app_assistant.py` (`run_app_assistant(query)` delegates to `assistant.answer` and keeps the return keys `answer`, `topic_allowed`; adds `sources`)
- `client/src/types/appAssistant.ts` (optional `sources`)
- `client/src/components/AppAssistantChat.tsx` (render sources as a small list under the answer)
- tests in `chatbot/tests/test_assistant.py`
- `chatbot/evals/assistant_golden.jsonl` (25 questions: 15 in-scope with the expected doc path, 5 off-topic, 5 injection)
- `chatbot/evals/run_assistant.py` (live, owner-authorised: retrieval hit@4, citation validity, refusal accuracy → `docs/eval/assistant.md`)

- [ ] **Step 1: failing tests (FakeLLM):**
  - chunking by headings;
  - BM25 returns the pool-booking chunk for "how do I cancel a pool seat";
  - below-threshold → no LLM call and the no-answer text;
  - invalid `[7]` citations are stripped;
  - the off-topic path;
  - `run_app_assistant` keeps its old keys.
- [ ] **Step 2:** implement; suites green.
- [ ] **Step 3:** hand off: `feat(assistant): answers grounded in the docs with citations`.

### Task 4: Observability (me, after Task 1)

**Files:**
- `planner/observability.py`:
  - `metrics` built on `prometheus_client`: `planner_runs_total{status}`, `planner_node_seconds{node}` (histogram), `planner_llm_calls_total{node}`, `planner_google_calls_total{node}`, `planner_errors_total{type}`;
  - `record(state_or_exception)` takes the trace;
  - `langfuse_callbacks()` returns `[]` unless `LANGFUSE_PUBLIC_KEY`/`LANGFUSE_SECRET_KEY` are set.
- `planner/runtime.py` (GroqLLM passes callbacks via `invoke(..., config={"callbacks": ...})`)
- `main.py` (`GET /metrics`, public; record after every plan)
- `chatbot/.env.example`, `docker-compose.yml` (optional `prometheus` + `grafana` services under a `profiles: [observability]` profile with a provisioned dashboard JSON), `docs/DEPLOYMENT.md` and README (how to view).

- [ ] **Step 1: failing tests:**
  - after a faked plan, `/metrics` contains `planner_runs_total{status="ok"} 1.0` and node histograms;
  - an exception increments `planner_errors_total`;
  - without Langfuse env, `langfuse_callbacks()` is empty and nothing is imported;
  - with env set, a handler object is returned (the langfuse client is monkeypatched).
- [ ] **Step 2:** implement; green.
- [ ] **Step 3:** hand off: `feat(observability): Prometheus metrics and optional Langfuse traces for the planner`.

### Task 5: Cassettes, CI eval, model comparison (agent, parallel)

**Files:**
- `chatbot/evals/cassette.py`:
  - `CassetteMaps(inner: MapsClient | None, path, mode: "record" | "replay")`;
  - the key is a stable hash of `(method, args)` with coordinates rounded to 5 decimals;
  - record writes JSON entries; replay raises `CassetteMiss(method, args)` on a missing key.
- `evals/run_planner.py`:
  - `--record PATH` / `--replay PATH` wrap the real ports' maps;
  - `--model NAME` overrides `GROQ_MODEL` for the run;
  - `--out`.
- `evals/cassettes/golden.json`: recorded by the owner-authorised live run.
- `evals/compare.py`: accept N reports for a model comparison table (`--models a.json b.json …` → `docs/eval/models.md`).
- `.github/workflows/ci.yml`: a new `eval` job runs `run_planner --replay evals/cassettes/golden.json --pause 3` only when the `GROQ_API_KEY` secret exists (same gate pattern as the e2e job), and uploads `latest.md`.
- `docs/eval/README.md`.

- [ ] **Step 1: failing tests:**
  - record then replay round-trips with zero inner calls;
  - a replay miss raises `CassetteMiss` naming the request;
  - keys are stable across float noise;
  - `--model` sets the model on the ports;
  - the comparison table for 3 summaries.
- [ ] **Step 2:** implement; green. Then (when Groq's daily limit allows) the owner-authorised live run:
  - `run_planner --yes --pause 2 --record evals/cassettes/golden.json` → `latest.md`;
  - `compare`;
  - a model comparison on replay with 2 other Groq models (`--replay … --model llama-3.3-70b-versatile` or the current equivalents listed by Groq) → `models.md`.
- [ ] **Step 3:** hand off: `eval: recorded Google cassettes, CI eval job, model comparison`.

## Parallelism

- Task 1 (me) first: Tasks 2 and 4 depend on it.
- Tasks 3 and 5 can run as agents immediately; they touch separate files. Task 5's only `main.py`-adjacent file is `evals/run_planner.py`.
- Task 4 touches `main.py` after Task 1.
- Live runs (Task 3's assistant eval, Task 5's record and models) wait for Groq's daily limit.
