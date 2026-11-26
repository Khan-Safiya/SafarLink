# Architecture decision records

Short records of the decisions that shaped SafarLink, with what each one cost. Numbers come from the code and from [`docs/eval/`](../eval/README.md).

| # | Decision |
|---|---|
| [0001](0001-one-planner-graph-instead-of-three-agents.md) | One planner graph instead of three agents |
| [0002](0002-deterministic-ranking.md) | Deterministic ranking; the LLM only parses and explains |
| [0003](0003-numbers-guard-on-explanations.md) | A numbers guard on LLM explanations, with a template fallback |
| [0004](0004-cassette-based-evals.md) | Record Google once, replay it for CI and model comparisons |
| [0005](0005-atomic-conditional-updates-for-booking.md) | Atomic conditional updates for seat booking and payments |
| [0006](0006-guest-accounts-for-the-public-demo.md) | Per-visitor guest accounts for the public demo |

## Non-decisions

- **No LangGraph checkpointer.** The planner runs one-shot and a clarifying question ends the turn, so there is no state to persist between calls. Only the WhatsApp bot keeps conversation state (Redis, `Whatsapp bot/sessions.js`).

Format: Status, Context, Decision, Consequences (including what got worse), Alternatives considered.
