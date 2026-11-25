# Security policy

## Reporting a vulnerability

Please report vulnerabilities **privately** using GitHub's [private vulnerability reporting](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability) (Security tab → "Report a vulnerability"). Do not open a public issue.

Please include the affected service, reproduction steps and potential impact. We aim to acknowledge reports within 72 hours.

## Supported versions

Only the latest `main` branch receives security fixes.

## Secrets handling

- All secrets are supplied through environment variables. Each service has a `.env.example` template, and real `.env` files are git-ignored.
- **If a secret is ever committed, treat it as compromised:** rotate it at the provider first, then remove it from history (e.g. with [`git filter-repo`](https://github.com/newren/git-filter-repo) or [BFG](https://rtyley.github.io/bfg-repo-cleaner/)). Deleting the file in a new commit is not enough, because it stays in git history.
- Earlier commits of this repository contained `client/.env` and `server/.env` (Clerk keys, Google Maps keys and a MongoDB URI). Those keys must be rotated.

## Known security considerations

These are documented trade-offs from the project's hackathon origins. See the [hardening checklist](docs/DEPLOYMENT.md#hardening-checklist) before deploying publicly.

| Area | Risk | Mitigation |
|---|---|---|
| Unverified user ids | v2 shared-auto, incident, feedback and pool-booking endpoints trust `userId` from the request, so a caller can act as another user (book or cancel seats, redeem coupons) | Require Clerk auth and use `req.auth.userId` |
| Socket.IO | No authentication; any client can broadcast incident alerts or seat changes to any room | Socket auth middleware; server-side emits only |
| AI service (`chatbot/`) | Endpoints are unauthenticated with CORS `*`, so anyone can spend your Groq and Maps quota; `GET /config` returns the server Maps key | Add API-key or JWT auth, rate limiting and a CORS allow-list |
| WhatsApp bot `/notify` | Unauthenticated; anyone who can reach it can send messages from the linked account | Keep it on a private network; require a shared-secret header |
| Demo endpoint `POST /api/shared-autos/v2/reset-ramesh` | Unauthenticated data reset | Remove or protect it in production |
| Google Maps browser key | Visible in the client bundle by design | Restrict it by HTTP referrer and API |
| CORS on API server and Socket.IO | `*` | Restrict to the client origin |
