# 0003. Numbers guard on explanations

Status: Accepted, 2026-11-26

## Context

The explain node asks the LLM to describe the recommendation in at most two sentences. An LLM that rounds, converts or invents a fare, duration or distance gives the rider a wrong number next to a correct map. Prompt rules ("use only these numbers") reduce this but do not enforce it.

## Decision

Every explanation passes `chatbot/planner/nodes/guard.py` before it is shown. The guard extracts each number with its unit and checks it against the figures in the ranked options' `reasons`: rupee amounts must equal a fare (rounded), minutes a duration, km a distance (tolerance 0.1 km), metres a walking distance (tolerance 50 m), and bare numbers or percentages must match some figure exactly. It also rejects a mention of a mode (bus, metro, auto, cab, taxi) that is not among the options. If the guard rejects the text, the node retries once with the rejection reason appended to the prompt. If the retry also fails, or the LLM call raises, a deterministic template is used ("Take the metro: about 31 min for ₹28. It's the cheapest option."). The result records `explanation_source` as `llm`, `llm_retry` or `template`.

## Consequences

- A wrong figure cannot reach the user. The worst case is a plainer sentence.
- Cost is bounded: at most 2 explain calls per query.
- `explanation_source` shows how often the guard bites. In the 60-query eval run of 2026-11-26 it never fired (0 retries, 0 templates), so the data has not yet exercised the guard, and the tests in `chatbot/tests/planner_tests/test_explain_guard.py` carry the confidence.
- What got worse: the guard is regex-based. It checks numbers and mode words, not meaning, so a sentence with correct numbers can still mislead ("cheapest" attached to the wrong option). It can also reject harmless text, such as a year or a bus number, and burn a retry.
- English only; numbers in other scripts are not parsed.

## Alternatives considered

- Trust the prompt. Cheapest, no guarantee.
- A second LLM as judge. Costs another call per query and can itself be wrong; numeric facts are better checked by code.
- No LLM text at all. Always safe, but the template is monotone and cannot mention rain or the runner-up.
