# 0001. One planner graph instead of three agents

Status: Accepted, 2026-11-26

## Context

The first version of the trip planner was three independent LLM agents (route, fare, buddy) that the `/agent` endpoint ran concurrently. Each agent re-read the query, and the route agent passed raw place names to Google Directions. On the 60-query golden set this cost 3.9 LLM calls and 8.6 Google calls per query, took 7.7 s at p50 (16.7 s at p95), errored on 4 of 60 queries, refused none of the 5 off-topic or injection cases, and sent a bare "Shivajinagar" to Directions, which routed it from Bengaluru.

## Decision

Replace them with one LangGraph graph in `chatbot/planner/`: parse (1 LLM call), resolve_places, fetch_candidates, enrich, rank, explain (1 LLM call). Only parse and explain use the LLM. Places are resolved with Places text search biased to Pune and filtered to its bounding box, and Directions only receives coordinates. An ambiguous or unknown place ends the run with a clarifying question. Off-topic input goes to a refuse node before any Google call. The old `/agent`, `/route`, `/fare` and `/buddy` endpoints stay, rebuilt on top of the planner in `planner/adapters.py` with their old response shapes. External services sit behind the interfaces in `planner/ports.py`, so tests use fakes.

## Consequences

Measured on the same golden set ([comparison](../eval/compare.md)): resolved to the right place 88% to 96%, errors 7% to 0%, off-topic refused 0/5 to 5/5, p50 latency -46%, LLM calls -53%, Google calls -52%.

What got worse:

- Google cost per query rose from $0.043 to $0.067. Places text search is $0.032 a call and replaces letting Directions guess.
- The planner asks a question on 1 of 60 clear trips ("COEP" matches more than one place in Pune).
- 3 of the 6 genuinely ambiguous trips are still answered without asking.
- The graph is more code to learn than three prompts, and the legacy adapters have to be kept in sync with the old shapes.

## Alternatives considered

- Keep three agents and fix them one by one. The resolution bug came from the architecture (no shared place step), and the three LLM calls per query would stay.
- A single tool-calling agent. Cheaper to write, but call count and latency would vary per query, and nothing would force the resolve-before-route order. The graph makes that order a fact of the code.
