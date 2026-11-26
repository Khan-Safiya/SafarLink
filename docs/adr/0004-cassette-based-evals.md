# 0004. Cassette-based evals

Status: Accepted, 2026-11-26

## Context

The golden set has 60 queries. A full planner run costs real Google quota (about $0.067 a query, so about $4) and Groq's free tier has a daily token limit. That is too expensive to run on every pull request or for every model comparison, and a live run is not repeatable because Google's answers change.

## Decision

Record every Google response once and replay it. `chatbot/evals/cassette.py` implements `CassetteMaps`, a `MapsClient` from `planner/ports.py` with two modes. In `record` mode it calls Google and saves each answer. In `replay` mode it never builds a Google client. Requests are keyed by a sha256 of canonical JSON of `{method, args}`, with floats rounded to 5 decimals (about 1 m) so coordinate noise still matches. The cassette is committed at `chatbot/evals/cassettes/golden.json`. CI runs `python -m evals.run_planner --replay`, and `--model` swaps the Groq model for a comparison while Google's answers stay fixed.

A replay miss fails the whole run with exit code 3 and the missing request printed. It is never scored as a per-case error and never falls through to Google, even where the calling code swallows exceptions (the Maps tools do), because misses are also kept in a separate `miss_log`.

## Consequences

- CI and model comparisons spend zero Google quota; only Groq is live.
- Differences between columns of a model comparison come from the LLM alone.
- What got worse: replays are only as stable as the LLM. If a model extracts a different place name than the recorded run, its Places query is new and the replay misses. That is the intended signal to re-record, but it means a comparison can stall on a model that phrases places differently.
- The cassette is a large JSON file in git and goes stale when Google's data or the planner's request shape changes. Re-recording is a manual, owner-authorised step that spends quota.
- Latency in a replay run reflects Groq and the planner, not Google, so it understates real latency.

## Non-decision: a Redis checkpointer

The plan mentioned a LangGraph checkpointer backed by Redis. The planner has none, so there is nothing to decide. Each run is one-shot, and a clarifying question ends the turn; the client sends the next message as a fresh request. Conversation state exists only in the WhatsApp bot (`Whatsapp bot/sessions.js`, Redis with a memory fallback).

## Alternatives considered

- Fakes only, never run live. Does not measure real resolution or Google cost.
- Live eval in CI. Costs money on every run and is flaky on rate limits.
- VCR-style HTTP recording. Would also capture Groq calls, which should stay live so that model changes show up.
