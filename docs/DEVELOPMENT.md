# Development guide

Everything you need to run, change and debug SafarLink locally. For a quick start, see the [root README](../README.md#getting-started).

- [Local stack](#local-stack)
- [Day-to-day commands](#day-to-day-commands)
- [Project conventions](#project-conventions)
- [Adding things](#adding-things)
- [Debugging](#debugging)
- [Quality checks](#quality-checks)

## Local stack

| Terminal | Directory | Command | URL |
|---|---|---|---|
| 1 | — | `docker run -d -p 27017:27017 --name safarlink-mongo mongo:7` | `mongodb://127.0.0.1:27017` |
| 2 | `server/` | `pnpm dev` | http://localhost:5000 (Swagger: `/api-docs`) |
| 3 | `chatbot/` | `uvicorn main:app --reload --port 8000` | http://localhost:8000 (OpenAPI: `/docs`) |
| 4 | `client/` | `pnpm dev` | http://localhost:5173 |
| 5 (optional) | `Whatsapp bot/` | `pnpm start` | notify API on :3001 |

**Minimum to see the UI:** MongoDB, server and client, plus Clerk and Maps keys. AI features additionally need the chatbot service with `GROQ_API_KEY`.

### No Docker?

- Use a free MongoDB Atlas cluster and set `MONGO_URI`, or
- install MongoDB Community Server and run `mongod`.

### Python version

The chatbot pins Python **3.13** (`chatbot/.python-version`). Python 3.14 works but prints a LangChain pydantic-v1 warning. With [uv](https://docs.astral.sh/uv/): `uv sync && uv run uvicorn main:app --reload`.

### pnpm build scripts

pnpm 10+ blocks dependency install scripts by default. If `esbuild` or `@clerk/shared` complain, run `pnpm approve-builds` in `client/`.

## Day-to-day commands

| Task | Command |
|---|---|
| Client dev server | `pnpm -C client dev` |
| Client production build | `pnpm -C client build` (runs `tsc -b` then `vite build`) |
| Client lint | `pnpm -C client lint` |
| Server dev (auto-reload) | `pnpm -C server dev` |
| Server typecheck | `pnpm -C server typecheck` |
| Server production build and run | `pnpm -C server build && pnpm -C server start:prod` |
| AI service dev | `cd chatbot && uvicorn main:app --reload --port 8000` |

## Project conventions

### Client

- TypeScript strict mode: unused imports and variables **fail the build**.
- Backend URLs **must** come from `src/config.ts` (`SERVER_URL`, `CHATBOT_URL`). Never hardcode `localhost`.
- Use the shared axios instance `src/api/axios.ts` for authenticated server calls. It attaches the Clerk token.
- UI primitives live in `src/components/ui/` (shadcn-style, Radix-based). Use the `@/` alias for `src/`.
- Types for AI-service responses live in `src/types/`. Keep them in sync with the pydantic models in `chatbot/agents/`.

### Server

- One router per resource in `routes/`, mounted in `index.ts`.
- Protect user-specific routes with `ClerkExpressRequireAuth()`. Read the user from `req.auth.userId`.
- Throw or `next(err)` for errors. The central handler in `index.ts` turns them into JSON (and `401` for auth).
- Document new endpoints with JSDoc `@swagger` blocks so they appear in `/api-docs`.

### AI service

- Response shapes are pydantic models. Add fields with defaults so existing clients don't break.
- Use the LLM only for language understanding. Compute routes, fares and rankings deterministically.
- Read config with `os.getenv`. Add new required variables to `_REQUIRED_ENV` in `main.py` and to `.env.example`.

## Adding things

### A new server endpoint

1. Add the handler to the right `server/routes/*.ts` (or create a router and mount it in `index.ts`).
2. Add or extend the Mongoose model in `server/models/`.
3. Add a `@swagger` JSDoc block.
4. Call it from the client through `src/api/axios.ts`.
5. Document it in [`docs/API.md`](API.md).

### A new AI capability

1. Create `chatbot/agents/<name>.py` with a pydantic output model and a `run_<name>(query)` function.
2. Expose it in `main.py` (validate empty input → `400`).
3. Add a TypeScript type in `client/src/types/` and a function in `client/src/api/chatbotApi.ts`.

### A new page

1. Create `client/src/pages/<Page>.tsx`.
2. Register the route in `src/App.tsx`, wrapped in `<SignedIn>` / `<RedirectToSignIn/>` if it needs auth.

## Debugging

| Problem | Where to look |
|---|---|
| Server request errors | Server console logs every request as `[timestamp] METHOD url`. Check `GET /health` for DB state. |
| Mongo `buffering timed out` | MongoDB not reachable. Check `MONGO_URI`. |
| AI `502 Upstream service error` | Uvicorn console has the full traceback (usually a Groq or Maps key or quota problem). |
| Inspecting AI calls | Set `LANGSMITH_TRACING=true` and `LANGSMITH_API_KEY` to trace LangChain runs. |
| Socket events | In browser devtools → Network → WS, inspect the `socket.io` frames. |
| Port already in use | Windows: `netstat -ano \| findstr :5000`, then `taskkill /PID <pid> /F`. macOS/Linux: `lsof -i :5000`. |

## Quality checks

Before opening a PR, all of these must pass:

```bash
pnpm -C client build          # typecheck + bundle
pnpm -C server typecheck
python -m compileall -q chatbot/agents chatbot/main.py chatbot/bot.py
```

`pnpm -C client lint` currently reports pre-existing warnings (mostly `no-explicit-any` and React hook rules). Don't add new ones.
