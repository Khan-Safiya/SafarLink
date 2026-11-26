# Deployment guide

How to take SafarLink to production. The recommended setup uses managed free or cheap tiers. Every service is stateless except MongoDB and the WhatsApp bot session.

- [Target topology](#target-topology)
- [1. MongoDB Atlas](#1-mongodb-atlas)
- [2. API server](#2-api-server)
- [3. AI service](#3-ai-service)
- [4. Client](#4-client)
- [5. WhatsApp bot](#5-whatsapp-bot)
- [External service setup](#external-service-setup)
- [Hardening checklist](#hardening-checklist)
- [Operations](#operations)

## Target topology

```mermaid
flowchart LR
    CDN["Vercel / Netlify<br/>client (static)"] --> API["Render / Railway<br/>server :$PORT"]
    CDN --> AI["Render / Cloud Run<br/>chatbot :$PORT"]
    API --> ATLAS[(MongoDB Atlas)]
    API --> BOT["Small VM<br/>WhatsApp bot (private)"]
    BOT --> AI
```

| Service | Host | Notes |
|---|---|---|
| Client | Vercel, Netlify or Cloudflare Pages | Static `dist/`; env vars are baked in at build time |
| API server | Render, Railway or Fly.io | Needs WebSocket support (all three have it) |
| AI service | Render, Railway or Google Cloud Run | CPU-light; most latency is Groq and Maps |
| Database | MongoDB Atlas | M0 free tier is fine for demos |
| WhatsApp bot | Always-on VM (e.g. a small Lightsail or e2-micro) | Needs Chromium and a persistent disk for `.wwebjs_auth/` |

## 1. MongoDB Atlas

1. Create a cluster and a database user.
2. Network access: allow your hosts' egress IPs (or `0.0.0.0/0` for a demo only).
3. Copy the connection string, e.g. `mongodb+srv://user:pass@cluster.x.mongodb.net/safarlink`, into the server's `MONGO_URI`.

## 2. API server

| Setting | Value |
|---|---|
| Root directory | `server` |
| Build command | `pnpm install --frozen-lockfile && pnpm build` |
| Start command | `pnpm start:prod` (runs `node dist/index.js`) |
| Health check path | `/health` (returns `503` when the DB is down) |
| Env vars | `MONGO_URI`, `CLERK_SECRET_KEY`, `CLERK_PUBLISHABLE_KEY`, `GOOGLE_MAPS_API_KEY`, `WA_BOT_URL` |

`PORT` is injected by the platform. Real env vars override any `.env` file. Don't use `pnpm start` (ts-node) in production: it compiles on boot and takes about a minute to start.

## 3. AI service

| Setting | Value |
|---|---|
| Root directory | `chatbot` |
| Runtime | Python 3.13 |
| Build command | `pip install -r req.txt` |
| Start command | `uvicorn main:app --host 0.0.0.0 --port $PORT --workers 2` |
| Health check path | `/health` |
| Env vars | `GROQ_API_KEY`, `GOOGLE_MAPS_API_KEY` (+ optional `WHATSAPP_*`) |

The process exits at startup with a clear message if a required variable is missing, so a bad deploy fails fast instead of serving errors.

For **Cloud Run**, a minimal `Dockerfile`:

```dockerfile
FROM python:3.13-slim
WORKDIR /app
COPY req.txt .
RUN pip install --no-cache-dir -r req.txt
COPY . .
CMD ["sh", "-c", "uvicorn main:app --host 0.0.0.0 --port ${PORT:-8000}"]
```

## 4. Client

| Setting | Value |
|---|---|
| Root directory | `client` |
| Build command | `pnpm install --frozen-lockfile && pnpm build` |
| Output directory | `dist` |
| Env vars (build time) | `VITE_CLERK_PUBLISHABLE_KEY`, `VITE_GOOGLE_MAPS_API_KEY`, `VITE_SERVER_URL`, `VITE_CHATBOT_URL` |

It is an SPA, so add a fallback rewrite so deep links like `/dashboard` work:

- **Vercel** `vercel.json`: `{ "rewrites": [{ "source": "/(.*)", "destination": "/" }] }`
- **Netlify** `public/_redirects`: `/*  /index.html  200`

## 5. WhatsApp bot

1. On the VM: install Node 20+, pnpm and Google Chrome (or Chromium).
2. `cd "Whatsapp bot" && pnpm install`, then set `CHATBOT_URL` to the AI service URL.
3. Run once interactively and scan the QR code. The session is saved to `.wwebjs_auth/`.
4. Keep it running with a process manager: `pm2 start index.js --name safarlink-bot && pm2 save`.
5. **Do not expose port 3001 publicly.** Only the API server should reach `/notify` (private network, firewall rule or tunnel).

> `whatsapp-web.js` automates WhatsApp Web and is not an official API. For production volume, use the Meta WhatsApp Cloud API path (`chatbot/bot.py`, webhook `/whatsapp`).

### Meta WhatsApp Cloud API (alternative)

1. Create a Meta app with the WhatsApp product, and get `WHATSAPP_TOKEN` and `WHATSAPP_PHONE_NUMBER_ID`.
2. Set the webhook URL to `https://<ai-service>/whatsapp`, with the verify token set to `WHATSAPP_VERIFY_TOKEN`, and set `WHATSAPP_APP_SECRET` to the Meta app secret (webhook POSTs without a valid signature are rejected).
3. Subscribe to the `messages` field.

## External service setup

| Service | What to configure |
|---|---|
| **Clerk** | Create a production instance; add your client domain; use `pk_live_` / `sk_live_` keys. |
| **Google Maps** | Enable Maps JavaScript, Directions, Distance Matrix, Places, Geocoding, Elevation and Time Zone. Use **two keys**: a browser key restricted by HTTP referrer, and a server key restricted by API (and IP if possible). Set a billing budget alert. |
| **Groq** | Create an API key. Watch rate limits; each `/agent` call makes several LLM calls. |

## Hardening checklist

- [ ] Rotate any key that was ever committed to git (see [SECURITY.md](../SECURITY.md)).
- [ ] Restrict CORS on the server (`cors({ origin: [...] })` and the Socket.IO `cors.origin`) and on the AI service (`allow_origins`) to your client domain.
- [ ] Add authentication (API key or Clerk JWT) and rate limiting to the AI service.
- [ ] Seed demo data with `pnpm -C server seed -- --force` only on a demo deployment.
- [ ] Add a shared-secret header check to the WhatsApp bot's `/notify`.
- [ ] Enable Atlas backups, and restrict Atlas network access to known IPs.
- [ ] Add `helmet` and request-size limits to Express.

## Operations

### Planner metrics and traces

- **Prometheus:** the AI service exposes `GET /metrics` (no auth; labels are only outcome, graph node and error type, no personal data). Useful series:
  - `planner_runs_total{status}`;
  - `planner_node_seconds{node}` (histogram);
  - `planner_llm_calls_total{node}`;
  - `planner_google_calls_total{node}`;
  - `planner_errors_total{type}`.

  Locally, `docker compose --profile observability up` adds Prometheus (`:9090`) and Grafana (`:3000`) with a provisioned "SafarLink trip planner" dashboard. On a host, scrape `https://<ai-service>/metrics` or put it behind your platform's private network.
- **Langfuse (optional):** set `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY` and `LANGFUSE_HOST` on the AI service to trace every planner LLM call (parse and explain) with tokens and latency. Install the package first: `pip install langfuse`. Nothing is sent when the keys are unset, and if the package is missing tracing switches itself off with one warning instead of failing requests. Prompts and answers are redacted (`[redacted]`) unless `LANGFUSE_CAPTURE_INPUT=true`, because riders type their own places, sometimes an address; timings, tokens and models are always traced.


| Concern | Recommendation |
|---|---|
| Health | Point uptime monitors (UptimeRobot, Better Stack) at both `/health` endpoints. |
| Logs | Platform log streams. The server logs each request line; uvicorn logs tracebacks. |
| Errors | Add Sentry to the client, server and AI service. |
| Cost | Google Maps is the main variable cost. Cache directions per origin/destination for a few minutes. |
| Scaling | API and AI services scale horizontally. With more than one server instance, add the Socket.IO Redis adapter so room broadcasts reach all instances. |
