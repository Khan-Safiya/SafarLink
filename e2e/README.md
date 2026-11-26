# SafarLink end-to-end tests

Playwright smoke test for the shared-auto booking flow, run against the full Docker stack.

`tests/shared-auto-booking.spec.ts`:

1. Signs in as a Clerk test user with `@clerk/testing` (a testing token, so no bot-protection challenge).
2. Opens `/shared-auto`, searches Bibwewadi → Swargate and books a seat on the seeded auto (driver Sunil, `MH 12 DA 1001`).
3. Checks the "Seat booked for …" toast and that the seat line drops (for example `3 of 3 seats left` → `2 of 3 seats left`).
4. Checks that a second, separately signed-in browser watching the same page sees the new count without reloading (socket update).
5. Cancels the seat through the confirm dialog and checks that the count goes back, so the data is left as it was.

Without credentials the test **skips** with a message listing the missing variables. It does not fail.

## 1. Create a Clerk test user (once)

Use a Clerk **development** instance. `clerkSetup()` refuses production secret keys.

1. Clerk dashboard → your dev application → **Configure → User & authentication**:
   - turn on **Username**,
   - turn on **Password**,
   - make sure no second factor is required for sign-in. The helper can't complete MFA.
2. **Users → Create user**: set a username (for example `e2e-rider`) and a strong password. An email address isn't needed for this test.
3. **Configure → API keys**: copy the publishable key (`pk_test_…`) and the secret key (`sk_test_…`).

Use the same dev instance that the stack is built with (the root `.env` `VITE_CLERK_PUBLISHABLE_KEY` and `server/.env` `CLERK_SECRET_KEY`). Otherwise the server rejects the test user's session.

## 2. Environment variables

| Variable | Required | What it is |
|---|---|---|
| `E2E_CLERK_USER_USERNAME` | yes | Test user's username |
| `E2E_CLERK_USER_PASSWORD` | yes | Test user's password |
| `CLERK_SECRET_KEY` | yes | Dev instance secret key (`sk_test_…`), used to fetch a testing token |
| `CLERK_PUBLISHABLE_KEY` | yes | Dev instance publishable key (`pk_test_…`) |
| `E2E_BASE_URL` | no | Client URL, default `http://localhost:5173` |

Set them in your shell, or put them in `e2e/.env` (gitignored; `playwright.config.ts` loads it, and real environment variables win):

```dotenv
E2E_CLERK_USER_USERNAME=e2e-rider
E2E_CLERK_USER_PASSWORD=...
CLERK_SECRET_KEY=sk_test_...
CLERK_PUBLISHABLE_KEY=pk_test_...
```

## 3. Run it

From the repo root:

```sh
# Stack: mongo, redis, server, chatbot, client (http://localhost:5173)
docker compose up -d --build --wait        # or: make up

# Demo data (the server image runs with NODE_ENV=production, hence --force)
docker compose exec server node dist/scripts/seed.js --force

# Test deps (npm, lockfile in e2e/package-lock.json) and the Chromium build Playwright uses
cd e2e
npm ci
npx playwright install chromium            # add --with-deps on a fresh Linux box

npx playwright test --list                 # shows the test
npx playwright test                        # runs it (opens the HTML report on failure)
npx playwright show-report                 # view the last report
npx tsc --noEmit -p .                      # type-check the e2e code
```

The chatbot container needs `chatbot/.env`. If you don't have one, start only what this test needs:

```sh
docker compose up -d --build --wait mongo redis server
docker compose up -d --build --wait --no-deps client
```

Traces, screenshots and videos of failed runs go to `e2e/test-results/`. The HTML report goes to `e2e/playwright-report/`. Both are gitignored.

Re-running is safe. The test cancels its seat in a `finally`. If a run still dies while the user holds a seat, the next run cancels that seat before it starts. `seed.js --force` also resets all demo autos.

## CI

The `e2e` job in `.github/workflows/ci.yml` runs only when the `E2E_CLERK_USER_USERNAME` repository secret is set. Otherwise it passes with a notice. Add these repository secrets (Settings → Secrets and variables → Actions):

| Secret | Value |
|---|---|
| `E2E_CLERK_USER_USERNAME` | test user's username |
| `E2E_CLERK_USER_PASSWORD` | test user's password |
| `E2E_CLERK_SECRET_KEY` | dev instance `sk_test_…` |
| `E2E_CLERK_PUBLISHABLE_KEY` | dev instance `pk_test_…` |

The job writes `server/.env` and the root `.env` from those secrets. It starts mongo, redis, server and client (not the chatbot), seeds the data and runs `npx playwright test`. The HTML report is uploaded as the `playwright-report` artifact.
