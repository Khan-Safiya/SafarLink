# Deployment guide

Runbook for the hosted demo: client on Vercel, API server and AI service on Render (Docker, free plan), MongoDB Atlas M0, Upstash Redis. Do the steps in order. The WhatsApp test number, Razorpay and the verification checklist come last. Every service is stateless except MongoDB.

- [Topology](#topology)
- [1. MongoDB Atlas](#1-mongodb-atlas)
- [2. Upstash Redis](#2-upstash-redis)
- [3. Clerk](#3-clerk)
- [4. Render blueprint](#4-render-blueprint)
- [5. Seed Atlas](#5-seed-atlas)
- [6. Vercel](#6-vercel)
- [7. Update CORS and authorized parties](#7-update-cors-and-authorized-parties)
- [8. WhatsApp (Meta Cloud API test number)](#8-whatsapp-meta-cloud-api-test-number)
- [9. Razorpay test keys and webhook](#9-razorpay-test-keys-and-webhook)
- [10. Verification checklist](#10-verification-checklist)
- [Free-tier notes](#free-tier-notes)
- [Operations](#operations)

## Topology

```mermaid
flowchart LR
    V["Vercel<br/>client (static)"] --> API["Render<br/>safarlink-server"]
    V --> AI["Render<br/>safarlink-ai"]
    API --> ATLAS[(MongoDB Atlas M0)]
    API --> REDIS[(Upstash Redis)]
    META["Meta Cloud API<br/>test number"] --> AI
```

`render.yaml` (repo root) defines both Render services. `client/vercel.json` defines the Vercel build and the SPA rewrite. Both services honour the `PORT` Render injects. `whatsapp-web.js` (`Whatsapp bot/`) is not part of the hosted demo; it stays a local-only option.

Keep a scratch note of these values as you go: Atlas URI, Redis URL, Clerk publishable key, secret key and JWKS URL, the two Render URLs, the Vercel URL.

## 1. MongoDB Atlas

1. Create a free **M0** cluster.
2. Database Access: add a user with a password (read/write to any database).
3. Network Access: add `0.0.0.0/0`. Render's free plan has no fixed egress IP, so this is the only option for a demo.
4. Connect, Drivers: copy the string and append the database name, e.g. `mongodb+srv://<user>:<pass>@<cluster>.mongodb.net/safarlink`. This is `MONGO_URI`.

## 2. Upstash Redis

1. Create a Redis database (free plan), region close to Singapore.
2. Copy the TLS URL, which starts with `rediss://` (not `redis://`). This is `REDIS_URL`. Set it on **both** Render services: the server uses it for idempotency keys and rate limits, the AI service for the Directions cache and the daily guest counts (without it those reset every time the free instance sleeps).

## 3. Clerk

Use one Clerk application for the demo and stay on its **development instance** (`pk_test_`, `sk_test_`). A Clerk production instance needs a domain you own, with DNS records, so it cannot run on `*.vercel.app`; switch to one only if you attach a custom domain.

1. **User & authentication, Email, Phone, Username:** enable **Username** as an identifier. Make sure **email is not required**. Demo guests are created with a username only, and Clerk rejects them otherwise (the server then answers 503 and the button shows "Demo login is unavailable right now").
2. **Sessions, Customize session token:** set the claims to

   ```json
   { "guest": "{{user.public_metadata.guest}}" }
   ```

   Without this, guests look like normal users to the AI service and get normal limits. The AI service logs a startup warning about it when `DEMO_MODE=true`.
3. **Domains:** only for a production instance on your own domain (see above). Also check that user creation accepts a first name: the server sends `firstName: "Guest"`. If **First and last name** is turned off, enable it as optional, or the endpoint answers 503.
4. From **API keys** copy `CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`, and the **JWKS URL** (`https://<frontend-api>/.well-known/jwks.json`, used as `CLERK_JWKS_URL`).

## 4. Render blueprint

1. Push the repo to GitHub.
2. Render dashboard: **New, Blueprint**, pick the repo. It reads `render.yaml` and proposes `safarlink-server` and `safarlink-ai`. Both use the free plan in Singapore.
3. Render prompts for every variable marked `sync: false`. Fill them from the tables below. Values you don't have yet (the Vercel URL, Razorpay, Meta) can be left blank now and set later under **Environment**.
4. Apply. When both services are live, note their URLs, e.g. `https://safarlink-server.onrender.com` and `https://safarlink-ai.onrender.com`.

### safarlink-server

| Variable | Value |
|---|---|
| `NODE_ENV` | `production` (preset) |
| `DEMO_MODE` | `true` (preset). Enables `POST /api/demo/guest`; when unset the endpoint answers 404 |
| `TRUST_PROXY` | `1` (preset). Render's load balancer is one hop, so `req.ip` is the visitor and every visitor gets their own rate limits. Without it, the whole internet shares one IP: 5 guest logins per hour in total. Never set `true`: a client could then spoof `X-Forwarded-For` |
| `LOG_LEVEL` | `info` (preset) |
| `MONGO_URI` | Atlas string from step 1 |
| `REDIS_URL` | `rediss://` URL from step 2 |
| `CLERK_PUBLISHABLE_KEY` | from Clerk |
| `CLERK_SECRET_KEY` | from Clerk. The guest endpoint needs it to create users |
| `GOOGLE_MAPS_API_KEY` | server key (Directions, Distance Matrix) |
| `CORS_ORIGINS` | your Vercel URL, set in step 7 (no trailing slash). Also used as Clerk's authorized parties: session tokens minted for other origins are ignored |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | from step 9. Without them, booking a pool seat answers 503 "Payments are not configured" |

Do not set `PORT` (Render injects it) or `PAYMENTS_ALLOW_LIVE`. Health check: `/ready` (MongoDB and Redis). `WA_BOT_URL` stays unset: there is no WhatsApp bot on Render, so pool-ride confirmations are switched off (one start-up log line says so).

### safarlink-ai

| Variable | Value |
|---|---|
| `DEMO_MODE` | `true` (preset). Turns on guest limits |
| `GUEST_DAILY_LIMIT` | `20` (preset). AI calls per guest per UTC day (guests also get 5 per minute) |
| `GUEST_DAILY_BUDGET` | `50` (preset). AI calls per UTC day across all guests, a cap on your Groq and Maps spend. While `DEMO_MODE=true`, non-guest web users (you included) spend it too, so the cap holds even if the session-token claim is missing |
| `REDIS_URL` | the same `rediss://` URL as the server. Keeps both daily counts across sleeps, restarts and redeploys; without it they reset every time the instance wakes |
| `GROQ_API_KEY` | Groq key |
| `GOOGLE_MAPS_API_KEY` | server key |
| `CLERK_JWKS_URL` | from Clerk |
| `CLERK_AUTHORIZED_PARTIES` | your Vercel URL, set in step 7 |
| `CORS_ORIGINS` | your Vercel URL, set in step 7 |
| `SERVICE_TOKEN` | any long random string (`openssl rand -hex 32`). Only the local WhatsApp bot uses it; set it anyway |
| `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET` | from step 8 |

The process exits at startup if `GROQ_API_KEY` or `GOOGLE_MAPS_API_KEY` is missing. Health check: `/health`.

### Google Maps: keys, budget alert and quota caps

Use a **server** Google key for both services and a separate **browser** key (restricted by HTTP referrer) for the client. Then set two limits in Google Cloud:

1. **Billing budget alert:** Billing, **Budgets & alerts**, create a budget for the project (for example $10 a month) with email alerts at 50 %, 90 % and 100 %.
2. **Daily request quotas as a hard stop:** Cloud Console, **APIs & Services**, open **Places API**, **Quotas**, and lower the requests-per-day limit (for example 1,000). Do the same for **Directions API**. A planner run makes about one Directions call per travel mode and up to two Places searches, so the default 50-call guest budget means at most roughly 200 Directions and 100 Places requests a day; cache hits make it fewer.

A budget alert only sends an email; Google keeps serving and billing requests after the threshold. The quota cap is what actually stops calls: once it is reached, that API answers `OVER_QUERY_LIMIT` until the next day, so a bug or an abuser can never run up more than the quota allows.

## 5. Seed Atlas

From your machine, with the Atlas URI (the seed is idempotent and marks rows `demo: true`):

```bash
MONGO_URI="mongodb+srv://<user>:<pass>@<cluster>.mongodb.net/safarlink" pnpm -C server seed
```

In PowerShell: `$env:MONGO_URI="..."; pnpm -C server seed`.

## 6. Vercel

1. **Add New, Project**, import the repo, set **Root Directory** to `client`. `client/vercel.json` supplies the install and build commands, the output directory (`dist`) and the SPA rewrite. Both commands run pnpm through `npx pnpm@10.14.0`, because Vercel's own pnpm detection only reads a `packageManager` field at the repo root (this repo has none) and otherwise falls back to an old pnpm that rejects the v9 lockfile (`ERR_INVALID_THIS`). `client/package.json` pins `packageManager: pnpm@10.14.0` (the lockfile's pnpm major), and `client/pnpm-workspace.yaml` allows esbuild's install script, so Vercel's install matches CI. Before the first deploy, check a clean install once with that exact pnpm: copy `client/` without `node_modules`, then `npx pnpm@10.14.0 install --frozen-lockfile && npx pnpm@10.14.0 build`.
2. Environment variables (build time; changing one needs a redeploy):

   | Variable | Value |
   |---|---|
   | `VITE_CLERK_PUBLISHABLE_KEY` | Clerk publishable key |
   | `VITE_GOOGLE_MAPS_API_KEY` | browser key, referrer-restricted to the Vercel domain |
   | `VITE_SERVER_URL` | `https://safarlink-server.onrender.com` |
   | `VITE_CHATBOT_URL` | `https://safarlink-ai.onrender.com` |
   | `VITE_DEMO_MODE` | `true`. Shows the "Try the demo" button |

3. Deploy and note the URL, e.g. `https://safarlink.vercel.app`.

## 7. Update CORS and authorized parties

With the Vercel URL known, go back to Render and set, with no trailing slash:

- `safarlink-server`: `CORS_ORIGINS` = Vercel URL
- `safarlink-ai`: `CORS_ORIGINS` = Vercel URL, and `CLERK_AUTHORIZED_PARTIES` = Vercel URL

Saving restarts each service. Add a custom domain to the lists (comma-separated) if you attach one.

## 8. WhatsApp (Meta Cloud API test number)

1. developers.facebook.com: create an app with the **WhatsApp** product. The API Setup page gives a test number, its **Phone number ID** (`WHATSAPP_PHONE_NUMBER_ID`) and a temporary access token (`WHATSAPP_TOKEN`; it expires in 24 hours, so generate a permanent system-user token if the demo has to last).
2. Add up to **5 recipient numbers** under "To". Each must confirm by a code. The test number can message only these.
3. Pick a long random `WHATSAPP_VERIFY_TOKEN`. Copy the app secret (App settings, Basic) into `WHATSAPP_APP_SECRET`. Set all four on `safarlink-ai`.
4. WhatsApp, Configuration: callback URL `https://<ai>/whatsapp`, verify token as above, then subscribe to the `messages` field.

## 9. Razorpay test keys and webhook

1. Razorpay dashboard in **Test mode**, Settings, API keys: generate keys. Set `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` on `safarlink-server`.
2. Settings, Webhooks: URL `https://<server>/api/payments/webhook`, a secret of your choosing (this is `RAZORPAY_WEBHOOK_SECRET`), events `payment.captured` and `payment.failed`.
3. Never use live keys here. The server refuses them unless `PAYMENTS_ALLOW_LIVE=true`.

## 10. Verification checklist

Wake both services first (see free-tier notes), then:

- [ ] `https://<server>/ready` returns 200 (MongoDB and Redis reachable).
- [ ] `https://<ai>/health` returns 200.
- [ ] Open the Vercel URL. "Try the demo" is visible, and clicking it signs you in as a `guest_xxxxxxxx` user. If it shows "Demo login is unavailable right now", recheck step 3 (username on, email not required) and `CLERK_SECRET_KEY`.
- [ ] The map and seeded shared autos load; the AI planner answers a query.
- [ ] `https://<ai>/metrics` returns Prometheus text (`planner_runs_total` appears after a plan).
- [ ] **Per-visitor guest logins:** from two networks (for example phone data and home wifi), each can create 5 guest logins in an hour, and the 6th on one network answers 429 while the other still works. If both share one count, `TRUST_PROXY` is missing or wrong; an `ERR_ERL_UNEXPECTED_X_FORWARDED_FOR` warning from express-rate-limit in the server log means the header is not trusted.
- [ ] **Guest limit works:** as a guest, make AI calls until the 21st returns **429**. (Each planner request counts; the first 20 succeed. If you hit a per-minute 429 earlier, wait a minute.) If the 21st still works, the session token claim is missing: redo step 3.2 and check the AI service log for the startup warning.
- [ ] **Token claim present:** in the browser console on the signed-in app run `await window.Clerk.session.getToken()`, paste the result at jwt.io (or decode the middle segment with `atob`), and confirm the payload contains `"guest": true`. A regular (non-guest) account must not have it.
- [ ] A pool-ride booking reaches Razorpay checkout and confirms with a test card (after step 9).
- [ ] A WhatsApp message to the test number gets a planner reply (after step 8).

Guest accounts older than 24 hours are deleted by a sweep that runs each time the server starts (every wake from sleep) and hourly while it stays awake. It removes the guest's data in MongoDB first (shared autos they drive, pool rides they host, incident reports and confirmations, feedback and coupons, their seats on other people's rides, the phone number on their payment records), then the Clerk user, so a failure is retried by the next sweep. Payment records themselves stay (test mode, refunds may still be running). Each IP can create 5 guest accounts per hour.

## Free-tier notes

- Render free web services **sleep after 15 minutes idle**. The first request then takes about 30 to 60 seconds. Open both service URLs a minute before showing the demo, or point an uptime monitor at `/health` and `/ready`.
- Free Render instances have no persistent disk; nothing here needs one.
- Atlas M0 and Upstash free plans have storage and request caps that are plenty for a demo.
- Groq's free tier has a daily token limit. `GUEST_DAILY_BUDGET` is what protects it from public traffic; lower it if the demo link is widely shared. The budget is a real daily cap only with `REDIS_URL` set on the AI service; without Redis it resets on every wake, and the Google quota caps above are the backstop.
- Rotate any key that was ever committed to git (see [SECURITY.md](../SECURITY.md)).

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
