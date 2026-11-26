# SafarLink shortcuts. No make on Windows? Each target's raw command is listed in
# README.md ("Getting started") and docs/DEVELOPMENT.md ("Local stack").

# chatbot virtualenv python: .venv/Scripts on Windows, .venv/bin elsewhere.
ifeq ($(OS),Windows_NT)
VENV_PY := .venv/Scripts/python
else
VENV_PY := .venv/bin/python
endif

.PHONY: up down logs seed test eval

## Build and start mongo, redis, server, chatbot and client in the background.
up:
	docker compose up --build -d

## Stop and remove the containers (the mongo-data volume is kept).
down:
	docker compose down

## Follow logs from every service.
logs:
	docker compose logs -f

## Seed demo data inside the running server container.
seed:
	docker compose exec server node dist/scripts/seed.js --force

## Server vitest + chatbot pytest, run locally (not in containers).
test:
	pnpm -C server test
	cd client && node node_modules/vitest/vitest.mjs run
	cd "Whatsapp bot" && node --test
	cd chatbot && $(VENV_PY) -m pytest tests -q

## Baseline agent eval. WARNING: calls Groq/Google for real and spends API quota.
## Owner-run only; never wire this into CI.
eval:
	cd chatbot && $(VENV_PY) -m evals.run_baseline
