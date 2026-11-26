# 0002. Deterministic ranking

Status: Accepted, 2026-11-26

## Context

Which option to recommend (cheapest, fastest, best value, or a weighted blend that accounts for rain and women's safety) can be decided from numbers the planner already has. The old agents asked the LLM to pick, so the same query could return different recommendations, and an eval could not say whether a change in the answer was a bug.

## Decision

`chatbot/planner/nodes/rank.py` is plain code. Fare, duration and walking distance are min-max normalised across the candidates and combined with weights chosen by the parsed `optimise` field (`balanced` 0.5/0.5, `cost` 0.8/0.2, `time` 0.2/0.8, `comfort` 0.3/0.4/0.3 with walking). Fixed penalties are added for a walk over the user's limit (1.0), for bus or walks over 800 m in women-safety mode (0.3 each) and for more than 300 m of exposed walking in heavy rain (0.3). Labels (`cheapest`, `fastest`, `best_value` as lowest fare per minute, `recommended` as lowest score) come from `argmin`, and each option gets a `reasons` list such as `fare_inr=28`, `duration_min=31`. The LLM only turns those reasons into two sentences (see [0003](0003-numbers-guard-on-explanations.md)).

## Consequences

- The ranking is reproducible and unit-testable, and the rank node costs 0 LLM calls and 0 Google calls.
- The reasons list is the single source of truth for every number the user sees.
- What got worse: the weights and penalties are hand-picked, not fitted to rider behaviour, and min-max normalisation makes scores relative to the candidate set (two near-identical options can look far apart). Changing the trade-off means editing constants and re-running the eval, not editing a prompt.
- Ties go to the first candidate in the list, which is stable but arbitrary.

## Alternatives considered

- Let the LLM rank. Flexible with free-text preferences, but non-reproducible, slower, and it can invent a reason. The parse step already maps preferences to `optimise`, so free text is still understood.
- Learn the weights from feedback data. There is no usage data yet, so there is nothing to fit.
