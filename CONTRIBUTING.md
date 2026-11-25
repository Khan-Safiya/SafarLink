# Contributing to SafarLink

Thanks for helping improve SafarLink! This guide covers how to propose changes.

## Ground rules

- Be respectful and constructive in issues and reviews.
- Never commit secrets. `.env` files are git-ignored; only `.env.example` files belong in the repo.
- Never commit `node_modules/`, `.venv/`, build output or WhatsApp session folders.

## Workflow

1. **Open or claim an issue** describing the bug or feature before large changes.
2. **Branch** from `main`:
   - `feat/<short-name>` for features
   - `fix/<short-name>` for bug fixes
   - `docs/<short-name>` for documentation
   - `chore/<short-name>` for tooling and refactors
3. **Set up locally**: see [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).
4. **Make focused commits** using [Conventional Commits](https://www.conventionalcommits.org/):
   ```
   feat(client): add trip sharing link
   fix(server): return 401 instead of 500 on missing token
   docs: document pool-ride endpoints
   ```
5. **Run the checks** (they must pass):
   ```bash
   pnpm -C client build
   pnpm -C server typecheck
   python -m compileall -q chatbot/agents chatbot/main.py chatbot/bot.py
   ```
6. **Open a pull request** with:
   - what changed and why
   - screenshots or GIFs for UI changes
   - any new env vars (also add them to the relevant `.env.example` and the README)
   - API changes reflected in [docs/API.md](docs/API.md)

## Code style

| Area | Style |
|---|---|
| TypeScript (client and server) | Strict mode; no unused code; prefer explicit types over `any`; ESLint config in `client/eslint.config.js` |
| React | Function components and hooks; UI primitives from `src/components/ui`; config from `src/config.ts` |
| Python | PEP 8; type hints; pydantic models for every API response |
| Commits | Conventional Commits, imperative mood |

## Reporting bugs

Include: steps to reproduce, expected vs actual behaviour, which service (client, server, chatbot or WhatsApp bot), logs or tracebacks, and your OS, Node and Python versions.

## Security issues

Please **do not** open public issues for vulnerabilities. See [SECURITY.md](SECURITY.md).
