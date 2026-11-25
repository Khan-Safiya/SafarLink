# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Fixed
- **client:** `BookingPage` crashed at runtime because the `Star` icon was used but not imported.
- **client:** production build (`tsc -b`) failed on unused imports and variables in `Landing`, `BookingPage`, `SharedAutoPage`, `VehiclePooling` and `Dock`.
- **server:** `axios` was imported by `routes/poolRides.ts` but missing from `package.json`, so a fresh install crashed on startup.
- **server:** unauthenticated requests to protected routes returned `500`. They now return `401 {"error":"Unauthenticated"}`.
- **server:** `.env` overrode real environment variables (`dotenv` `override: true`), which broke platform-injected `PORT` and secrets.
- **chatbot:** `/route/export` built the PDF filename from raw user input, which allowed path traversal. The filename is now sanitised.
- **chatbot:** the WhatsApp webhook raised `NameError` on malformed payloads.
- **chatbot:** a missing API key crashed import with a cryptic `googlemaps` error. Startup now names the missing variables.

### Added
- `client/src/config.ts`: backend URLs configurable via `VITE_SERVER_URL` and `VITE_CHATBOT_URL` (replaced 10 hardcoded `localhost` URLs).
- `GET /health` on the server, with a MongoDB status check (`200` or `503`).
- Central JSON error handler in the server, and a JSON `502` handler for upstream failures in the AI service.
- Server `build`, `start:prod` and `typecheck` scripts. The compiled build starts in under a second, versus about a minute with ts-node.
- `.env.example` for every service and a root `.gitignore`.
- Documentation: README, `docs/ARCHITECTURE.md`, `docs/API.md`, `docs/DEVELOPMENT.md`, `docs/DEPLOYMENT.md`, `CONTRIBUTING.md`, `SECURITY.md`.

### Removed
- Committed `server/node_modules/` (about 17,400 files), `.env` files, the WhatsApp Web cache and the nodemon restart marker from version control.
