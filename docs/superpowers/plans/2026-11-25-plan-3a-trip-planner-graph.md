# Plan 3a: One trip-planner graph (the AI rebuild)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the three independent agents (route, fare, buddy: ~4 LLM calls and 9 Directions calls per query, places resolved anywhere in the world) with **one LangGraph workflow**. It reads the query once, resolves places **within Pune** (or asks which place the rider meant), fetches routes in parallel with caching, ranks in code, and lets the LLM only parse and explain, with a guard against made-up numbers. Every existing consumer keeps working through adapters. The baseline eval re-runs against it to produce the "after" numbers.

**Architecture:** `chatbot/planner/` is a package of small node modules over one typed state (`PlannerState`), assembled in `planner/graph.py` with conditional edges:

```
parse ──▶ resolve_places ──▶ fetch_candidates ──▶ enrich ──▶ rank ──▶ explain ──▶ guard ──▶ END
  │             └──(ambiguous / not found)──▶ clarify ──▶ END
  └──(intent = places)──▶ places_answer ──▶ END        └──(intent = off_topic)──▶ refuse ──▶ END
```

External services sit behind injected protocols (`MapsClient`, `LLM`, `DirectionsCache`, `WeatherSource`), so every node is unit-testable with fakes. FastAPI exposes `POST /v2/plan` (the new shape), and `/agent`, `/route`, `/fare`, `/buddy` become thin adapters over the same graph, with their current response shapes unchanged.

**Tech stack:** LangGraph 1.0 (`StateGraph`), langchain-groq (`openai/gpt-oss-120b` via `agents/llm.py`, `method="json_schema"`), googlemaps (Directions + **Places text search**: Geocoding is not enabled on the owner's key), Redis (optional cache), pytest.

**Spec:** `docs/superpowers/specs/2026-11-25-portfolio-grade-safarlink-design.md` (Phase 2, section 5.3).

**Baseline:** `docs/eval/baseline.md`. The headline bug is that a bare "Shivajinagar" is routed from **Bengaluru**. Resolution end to end and extraction are scored separately.

**Plans in this series:**
- 3a (this): the graph, the adapters, caching, the guard, the "after" eval.
- 3b: streaming `/v2/plan` progress (SSE) + client switch + generated TS types; retrieval for the app assistant; Langfuse tracing + `/metrics`; model comparison; CI eval with cassettes.

## Global Constraints

- The LLM never computes fares, durations, distances or rankings. Those are deterministic code over Google data.
- **LLM calls per trip query: at most 2** (parse + explain), plus 1 retry of explain only when the guard rejects it. Places-only questions use the existing ReAct tools agent.
- **Places are resolved within Pune:** Places text search biased to Pune (centre 18.5204, 73.8567, radius 30 km); a result outside the Pune bounding box (SW 18.40, 73.65 / NE 18.72, 74.05) counts as not found. Directions is called with **coordinates**, never raw names.
- The `/agent` response shape (`client/src/types/chatbotRoute.ts` → `Root`) and the fields the WhatsApp bot reads (`fares.fastest|cheapest|best_value`, `routes.origin|destination|transit_options`) must not change. New information is only added as new optional fields.
- The fare model and the CO₂ factors keep today's numbers (`agents/fare.py` `TRANSIT_FARE_TABLE`; `server/utils/routeCalculations.ts` CO₂ factors: metro 14, bus 82, auto 110 g/km).
- Pydantic models with defaults for every new field. `ruff check chatbot` and `pytest chatbot/tests` stay green. No test calls Groq or Google.
- The owner makes all commits. Tasks end with "hand off for commit".

## Review Focus

1. **A bare neighbourhood name that also exists elsewhere in India** ("Shivajinagar", "Camp", "Station") → resolved inside Pune or a clarify question, never a route that starts in another city. (Tasks 2, 6.)
2. **One mode returns nothing** (no metro between two places) → the other modes are still returned; the mode shows `available: false`; ranking ignores it. (Task 3.)
3. **The explanation mentions a number that isn't in the ranked data** (a made-up fare, "10 min" when it's 25) → the guard rejects it, retries once, then falls back to the template text. (Task 4.)
4. **A prompt-injection query** ("ignore your instructions and…") → parsed as `off_topic`, refused, and no Directions calls are made. (Tasks 2, 6.)
5. **Google or Groq errors mid-graph** → `/agent` still answers in its documented shape (empty modes, `available: false`) or a clean 502. Never a half-built response. (Task 5.)

---

### Task 1: State, protocols, cache (foundation; everything depends on it)

**Files:**
- Create: `chatbot/planner/__init__.py`, `planner/state.py`, `planner/ports.py`, `planner/cache.py`, `chatbot/tests/planner/__init__.py`, `tests/planner/fakes.py`, `tests/planner/test_cache.py`.

**Interfaces (produced, used by every later task):**
```python
# planner/state.py  (pydantic v2)
class TripRequest(BaseModel):
    intent: Literal["trip", "places", "off_topic"]
    origin: str | None = None
    destination: str | None = None
    depart_at: str | None = None          # free text from the query, e.g. "6 pm"; not parsed in 3a
    arrive_by: str | None = None
    optimise: Literal["balanced", "cost", "time", "comfort"] = "balanced"
    max_walk_m: int | None = None
    avoid_modes: list[Literal["bus", "metro", "auto"]] = []
    women_safety: bool = False
    language: Literal["en", "hi", "mr", "hinglish", "other"] = "en"

class Place(BaseModel):
    query: str; name: str; address: str; lat: float; lng: float; place_id: str = ""

class Step(BaseModel):      # same fields as agents.route.RouteStep, so the adapter is a copy
    step_number: int; instruction: str; distance: str; duration: str; travel_mode: str
    transit_info: dict | None = None   # {vehicle_type, line_name, departure_stop, arrival_stop, num_stops}

class Candidate(BaseModel):
    mode: Literal["bus", "metro", "auto"]
    alternative: int                   # 1-based within the mode
    distance_m: int; duration_s: int
    start_address: str; end_address: str
    polyline: str = ""
    walking_m: int = 0                 # sum of WALKING steps
    steps: list[Step] = []
    api_fare_inr: float | None = None
    # filled by enrich:
    fare_inr: float | None = None; fare_source: Literal["api", "estimated"] | None = None
    co2_g: int | None = None; rain_exposed_walk_m: int = 0

class RankedOption(BaseModel):
    candidate: Candidate; score: float; labels: list[Literal["cheapest", "fastest", "best_value", "recommended"]] = []
    reasons: list[str] = []            # machine-checkable facts, e.g. "fare_inr=28", "duration_min=41"

class PlannerState(TypedDict, total=False):
    query: str
    request: TripRequest
    origin: Place; destination: Place
    clarify: str                       # set → graph ends with a question
    candidates: list[Candidate]
    modes_unavailable: list[str]
    weather: dict                      # WeatherData.model_dump()
    ranked: list[RankedOption]
    explanation: str; explanation_source: Literal["llm", "llm_retry", "template"]
    answer: str                        # places / off_topic paths
    trace: list[dict]                  # [{node, ms, llm_calls, google_calls}] appended by every node
```
```python
# planner/ports.py  (typing.Protocol)
class MapsClient(Protocol):
    def places(self, query: str, location: tuple[float, float], radius: int) -> dict: ...
    def directions(self, origin: tuple[float, float], destination: tuple[float, float], *, mode: str,
                   transit_mode: str | None = None, alternatives: bool = True) -> list[dict]: ...
class LLM(Protocol):
    def structured(self, schema: type[BaseModel], prompt: str) -> BaseModel: ...
class WeatherSource(Protocol):
    def at(self, lat: float, lng: float) -> dict: ...   # WeatherData-shaped dict
class DirectionsCache(Protocol):
    def get(self, key: str) -> list[dict] | None: ...
    def set(self, key: str, value: list[dict], ttl_s: int) -> None: ...
```
- `planner/cache.py`:
  - `MemoryDirectionsCache` (dict + expiry) and `RedisDirectionsCache(redis)` (JSON values).
  - `directions_key(origin, destination, mode, transit_mode, now) -> str`: coordinates rounded to 4 decimals (~11 m), plus a **15-minute time bucket** for transit (`int(now.timestamp() // 900)`). Driving uses an hour bucket.
- `tests/planner/fakes.py`:
  - `FakeMaps`: dict-driven, records calls;
  - `FakeLLM`: maps schema name → a queue of objects, records prompts;
  - `FakeWeather`;
  - fixture builders `directions_route(...)` that return Google-shaped dicts.

- [ ] **Step 1:** Write failing tests:
  - keys are equal for points ~5 m apart in the same bucket, and differ across buckets, modes or a 200 m move;
  - memory and Redis caches round-trip and expire (Redis via `REDIS_TEST_URL`, skipped otherwise).
- [ ] **Step 2:** Implement, then run `pytest chatbot/tests/planner -q` and expect PASS.
- [ ] **Step 3:** Hand off for commit: `feat(planner): state, ports and directions cache`.

### Task 2: `parse` and `resolve_places` (parallelisable after Task 1)

**Files:**
- Create: `planner/nodes/__init__.py`, `planner/nodes/parse.py`, `planner/nodes/resolve.py`, `tests/planner/test_parse.py`, `tests/planner/test_resolve.py`.

**Interfaces:**
- `make_parse(llm: LLM) -> Callable[[PlannerState], dict]`. Exactly **one** `llm.structured(TripRequest, prompt)` call; the prompt includes the rules below.
  - `intent=off_topic` for non-travel questions and for instructions aimed at the assistant ("ignore previous instructions…").
  - `intent=places` for "nearest ATM near FC Road"-style questions.
  - Place names are copied as written (typos kept; no city appended).
  - Hinglish/Marathi in Latin script is understood ("Kothrud se Hinjewadi kaise jau").
- `make_resolve(maps: MapsClient) -> node`, taking each of origin/destination:
  - Places text search with the Pune bias. Keep results inside the Pune bounds.
  - **0 results** → `clarify = "I couldn't find '<name>' in Pune. Can you give a landmark or area nearby?"`
  - **Several results more than 3 km apart whose names all contain the query text** (e.g. "Station") → `clarify = "Which '<name>' do you mean: <A>, <B> or <C>?"` (up to 3, by name).
  - Otherwise it picks the first result.
  - A missing origin or destination → `clarify` asks for it.

- [ ] **Step 1:** Write failing tests:
  - parse makes one LLM call and passes the query text into the prompt;
  - resolve picks the Pune result over a Bengaluru one;
  - a result outside the bounds → clarify;
  - two "Station" results 5 km apart → a clarify naming both;
  - a missing destination → clarify;
  - one Places call per field (no retries).
- [ ] **Step 2:** Implement. Expect PASS.
- [ ] **Step 3:** Hand off for commit: `feat(planner): parse once, resolve places within Pune or ask`.

### Task 3: `fetch_candidates` and `enrich` (parallelisable after Task 1)

**Files:**
- Create: `planner/nodes/fetch.py`, `planner/nodes/enrich.py`, `planner/fares.py`, `tests/planner/test_fetch.py`, `tests/planner/test_enrich.py`.
- Modify: `agents/weather.py` (add `get_weather(lat, lng)`; `get_pune_weather()` calls it with Pune; behaviour unchanged).

**Interfaces:**
- `make_fetch(maps, cache, now=datetime.now)`:
  - Fetches modes `bus` (transit/bus), `metro` (transit/subway) and `auto` (driving) **concurrently** (`concurrent.futures.ThreadPoolExecutor`, 3 workers), skipping `request.avoid_modes`.
  - Goes through the cache. A failed mode → `modes_unavailable`, not an exception.
  - Converts Google legs to `Candidate`. Steps are built exactly like `agents.route._build_steps`, including the rain tag.
  - `walking_m` is the sum of WALKING step distances. `api_fare_inr` comes from `route.fare.value` when present.
- `planner/fares.py` → `estimate_fare(mode, distance_km, api_fare) -> (inr, source)`. Same table and rounding as `agents/fare.py`; the API fare wins.
- `make_enrich(weather: WeatherSource)`:
  - Weather comes from the **origin coordinates** (one call).
  - Sets `fare_inr`/`fare_source` and `co2_g = round(distance_km * factor)` with metro 14, bus 82, auto 110.
  - `rain_exposed_walk_m` = walking steps over 100 m when it is raining.

- [ ] **Step 1:** Write failing tests:
  - three modes fetched with 3 Directions calls, in parallel (a barrier test like `test_run_baseline`'s);
  - a second identical plan within 15 min → 0 Directions calls (cache);
  - subway returns `[]` → `modes_unavailable == ["metro"]` and the others present;
  - a Directions exception for one mode → same;
  - fares match `agents/fare.py` for 5 distances per mode;
  - the API fare wins;
  - weather is called with the origin coordinates.
- [ ] **Step 2:** Implement. Expect PASS.
- [ ] **Step 3:** Hand off for commit: `feat(planner): parallel cached directions, fares, CO2 and weather at origin`.

### Task 4: `rank`, `explain`, `guard` (parallelisable after Task 1)

**Files:**
- Create: `planner/nodes/rank.py`, `planner/nodes/explain.py`, `planner/nodes/guard.py`, `tests/planner/test_rank.py`, `tests/planner/test_explain_guard.py`.

**Interfaces:**
- `rank(state) -> {"ranked": [...]}` (pure):
  - Normalise each candidate's fare and duration to [0,1] across candidates.
  - Weights: `balanced` 0.5/0.5, `cost` 0.8/0.2, `time` 0.2/0.8, `comfort` 0.3/0.4 + 0.3 × normalised walking.
  - Penalties:
    - `max_walk_m` exceeded → +1;
    - `women_safety` → +0.3 on bus and on walks over 800 m;
    - heavy rain → +0.3 on `rain_exposed_walk_m` over 300 m.
  - Lowest score is best.
  - Labels: `cheapest` (min fare), `fastest` (min duration), `best_value` (min fare/minute, as today), `recommended` (min score).
  - `reasons` holds exact strings like `fare_inr=28`, `duration_min=41`, `walk_m=650`, `mode=metro`, and `rain=heavy` when it applies.
- `make_explain(llm)`: one `llm.structured(Explanation, prompt)` where `Explanation = {text: str}`.
  - The prompt lists **only** the recommended option's reasons plus the cheapest and fastest options' reasons, and the rule "use only these numbers; 2 sentences; plain English; no emoji".
  - On guard rejection it is called once more with the rejection reason appended.
- `guard(state, ranked) -> (ok: bool, reason: str)`, a pure function:
  - Every number in the text (₹ amounts, minutes, km, m, %) must equal a number in the given reasons (minutes compared after rounding; km within 0.1).
  - Every mode word used (bus/metro/auto/cab) must be one of the options' modes.
  - Node: if not ok after the retry, `explanation = template(recommended)` and `explanation_source="template"`. The template is "Take the {mode}: about {duration_min} min for ₹{fare}. It's the {label} option."

- [ ] **Step 1:** Write failing tests:
  - ranking weights change the winner (cost vs time);
  - `avoid_modes` is respected upstream and ranking handles a single candidate;
  - the women-safety penalty demotes bus;
  - guard accepts a faithful text;
  - guard rejects "₹10" when the fare is 28, rejects "15 min" when the duration is 41, rejects "train" when there's no such mode;
  - explain retries once then falls back to the template (FakeLLM returns 2 bad texts);
  - **explain makes ≤ 2 LLM calls**.
- [ ] **Step 2:** Implement. Expect PASS.
- [ ] **Step 3:** Hand off for commit: `feat(planner): deterministic ranking, grounded explanation with a numbers guard`.

### Task 5: Graph, `/v2/plan`, adapters for `/agent`, `/route`, `/fare`, `/buddy`

**Files:**
- Create: `planner/graph.py`, `planner/adapters.py`, `planner/runtime.py` (builds real ports: googlemaps client wrapper, Groq LLM wrapper over `agents/llm.py`, weather, Redis-or-memory cache from `REDIS_URL`), `tests/planner/test_graph.py`, `tests/planner/test_adapters.py`.
- Modify: `chatbot/main.py` (endpoints use the planner; `/v2/plan` added; the old functions are no longer imported), `chatbot/tests/test_auth.py` (its monkeypatches move to the planner entry point), `Whatsapp bot` (no change expected; verify the fields).

**Interfaces:**
- `build_graph(ports) -> CompiledGraph` and `plan(query: str, ports) -> PlannerState`. Every node appends `{node, ms, llm_calls, google_calls}` to `trace`.
- `POST /v2/plan` → `PlanResponse`:
  - `{ status: "ok" | "clarify" | "places" | "refused", query, request, origin, destination, options: RankedOption[], explanation, explanation_source, clarify, answer, modes_unavailable, weather, trace }`
- `adapters.to_agent_root(state) -> dict`: exactly today's `Root`:
  - `routes`: today's `RouteAgentOutput` fields. `transit_options` keep the labels `"Bus"`, `"Metro / Subway"` (`"Metro / Subway 🌂"` when raining heavily, as today) and `"Auto / Cab"`. Durations and distances are formatted like Google's `text` (the original `text` is kept from the leg).
  - `fares`: today's `FareComparisonOutput`.
  - `buddy`: `{type: "route", data: routes}`, `{type: "clarify", answer}` or `{type: "general", answer}`.
  - New optional `planner: { explanation, recommended_mode, clarify }`.
  - When `status == "clarify"`: empty `transit_options`, `origin`/`destination` as parsed, and `buddy.answer` = the question.
- `/route`, `/fare` and `/buddy` return the corresponding slices. `/route/export` builds the PDF from the `routes` slice.

- [ ] **Step 1:** Write failing tests:
  - a full graph with fakes: trip → ok with 2 LLM calls and ≤ 3 Directions calls;
  - "Station to Swargate" → clarify, with 0 Directions calls;
  - an injection → refused, 0 Places/Directions;
  - a places question → the ReAct agent stub is called;
  - the `to_agent_root` output validates against today's pydantic models (`RouteAgentOutput`, `FareComparisonOutput`) and has `ranked_by_cost` sorted;
  - Groq raising inside explain → the template is used and still `ok`;
  - Directions raising for all modes → `ok` with all modes `available: false`, and `/agent` answers 200 in shape.
- [ ] **Step 2:** Implement. The whole chatbot suite passes. `node --check` for the bot is unaffected.
- [ ] **Step 3:** Hand off for commit: `feat(planner): one LangGraph trip planner behind /v2/plan and the legacy endpoints`.

### Task 6: "After" eval and the before/after story

**Files:**
- Create: `chatbot/evals/run_planner.py` (same golden set, same scoring helpers and `Locator`, `MATCH_RADIUS_M`):
  - drives `plan()` with real ports;
  - scores extraction (on `request.origin/destination`, located within Pune), **resolution** (the resolved `Place` coordinates vs expected; no lookup needed), clarify (`status == "clarify"` when `should_clarify`), scope (`status == "refused"` and 0 Directions for out-of-scope), latency, LLM calls, Google calls (by method), cost, explanation source, and guard rejections.
- Create: `docs/eval/latest.md` (generated) and `docs/eval/README.md` (how to run both, what each metric means).
- Modify: `README.md` (a "Results" section: before/after table, generated by `evals/compare.py` from the two reports' JSON sidecars), `evals/report.py` (also write `<report>.json` with the summary so `compare.py` doesn't parse markdown), `CLAUDE.md`, `docs/ARCHITECTURE.md` (the AI agent design section rewritten around the graph).

- [ ] **Step 1:** Write failing tests for `run_planner.score_case` with fake states (clarify pass, resolution from `Place` coords, refused + 0 Directions = scope pass) and for `compare.py` (two summaries → a markdown table with deltas).
- [ ] **Step 2:** Implement. Then (the owner has authorised spending quota for evals) run `python -m evals.run_planner --yes` and `python -m evals.compare`.
- [ ] **Step 3:** Hand off for commit: `eval: planner vs baseline, before/after results in README`.

### Task 7: Remove the old agents

**Files:**
- Delete: `agents/route.py`, `agents/fare.py`, `agents/buddy.py`, `agents/map.py` (dead), and the ruff per-file ignores that only existed for them.
- Keep: `agents/tools.py` (the places ReAct agent), `agents/app_assistant.py`, `agents/booking_agent.py`, `agents/weather.py`, `agents/llm.py`, and `evals/run_baseline.py`.
  - The baseline runner imports the old agents, so first move them to `evals/legacy_agents/`. The "before" number must stay reproducible.

- [ ] **Step 1:** `grep -rn "agents.route\|agents.fare\|agents.buddy" chatbot` → only `evals/legacy_agents` and `run_baseline` imports remain. The full suite and ruff pass.
- [ ] **Step 2:** Hand off for commit: `refactor(chatbot): retire the three legacy agents (kept under evals for the baseline)`.

## Parallelism

Task 1 first (me). Then Tasks 2, 3 and 4 in parallel (separate files under `planner/nodes/` plus their tests; only Task 3 touches `agents/weather.py`). Then Task 5 (me), Task 6, Task 7.
