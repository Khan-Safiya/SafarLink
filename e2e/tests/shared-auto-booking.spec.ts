import { test, expect, type Locator, type Page } from '@playwright/test';
import { clerk, setupClerkTestingToken } from '@clerk/testing/playwright';
import { missingEnv, SKIP_MESSAGE } from '../env';

/**
 * Smoke test for the shared-auto flow on a seeded stack (docker compose up + seed):
 * sign in, book a seat, see the seat count drop here and live in a second browser, cancel.
 *
 * It targets the seeded Bibwewadi → Swargate auto (server/scripts/seed.ts: driver Sunil,
 * vehicle MH 12 DA 1001, 3 seats) so it never touches a real driver's auto.
 */
const FROM = 'Bibwewadi';
const TO = 'Swargate';
const SEEDED_DRIVER = 'Sunil';
const SEEDED_VEHICLE = 'MH 12 DA 1001';

const missing = missingEnv();
test.skip(missing.length > 0, SKIP_MESSAGE(missing));

/** Signs the page in as the E2E test user with a Clerk testing token (no bot-protection challenge). */
async function signIn(page: Page): Promise<void> {
    await setupClerkTestingToken({ page });
    await page.goto('/'); // the landing page is public and loads Clerk
    await clerk.signIn({
        page,
        signInParams: {
            strategy: 'password',
            identifier: process.env.E2E_CLERK_USER_USERNAME!,
            password: process.env.E2E_CLERK_USER_PASSWORD!,
        },
    });
}

/** Opens /shared-auto, searches the seeded route and returns the seeded auto's card. */
async function openSeededAuto(page: Page): Promise<Locator> {
    await page.goto('/shared-auto');
    const search = page.getByRole('search', { name: 'Search shared autos' });
    await search.getByLabel('From', { exact: true }).fill(FROM);
    await search.getByLabel('To', { exact: true }).fill(TO);
    await search.getByRole('button', { name: 'Search', exact: true }).click();

    const card = page.getByRole('listitem').filter({ hasText: SEEDED_VEHICLE });
    await expect(card, `No ${FROM} → ${TO} auto with ${SEEDED_VEHICLE}. Did you run the seed?`).toBeVisible();
    return card;
}

/** The card's seat line, e.g. "2 of 3 seats left" or "No seats left". */
const seatLine = (card: Locator) => card.getByText(/^(\d+ of \d+ seats left|No seats left)$/);

const seatLabel = (left: number, total: number) => (left === 0 ? 'No seats left' : `${left} of ${total} seats left`);

async function readSeats(card: Locator): Promise<{ left: number; total: number }> {
    const text = (await seatLine(card).textContent()) ?? '';
    const match = text.match(/^(\d+) of (\d+) seats left$/);
    if (!match) throw new Error(`The seeded auto has no free seat ("${text}"). Re-run the seed and try again.`);
    return { left: Number(match[1]), total: Number(match[2]) };
}

/** Cancels the user's seat through the confirm dialog and waits for the success toast. */
async function cancelSeat(page: Page, card: Locator): Promise<void> {
    await card.getByRole('button', { name: 'Cancel booking', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Cancel your seat?' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel seat', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText('Booking cancelled. Your seat is free for others.')).toBeVisible();
}

test('book a shared-auto seat, see it live in a second browser, then cancel it', async ({ page, browser }) => {
    await signIn(page);
    const card = await openSeededAuto(page);

    // A previous run that died mid-test may have left this user booked: free the seat first.
    const cancelButton = card.getByRole('button', { name: 'Cancel booking', exact: true });
    if (await cancelButton.isVisible()) await cancelSeat(page, card);

    await expect(seatLine(card)).toBeVisible();
    const { left, total } = await readSeats(card);

    // Second, independent browser context (own cookies, own Clerk session, own socket) watching the same auto.
    const watcherContext = await browser.newContext();
    try {
        const watcher = await watcherContext.newPage();
        await signIn(watcher);
        const watcherCard = await openSeededAuto(watcher);
        await expect(watcher.getByText('Seats update live')).toBeVisible();
        await expect(seatLine(watcherCard)).toHaveText(seatLabel(left, total));

        try {
            await test.step('book a seat', async () => {
                await card.getByRole('button', { name: `Book seat with ${SEEDED_DRIVER}`, exact: true }).click();
                await expect(page.getByText(new RegExp(`^Seat booked for .+\\. ${SEEDED_DRIVER} will pick you up shortly\\.$`))).toBeVisible();
                await expect(seatLine(card)).toHaveText(seatLabel(left - 1, total));
                await expect(card.getByText('Your seat is booked')).toBeVisible();
            });

            await test.step('the second browser sees the seat go, without reloading', async () => {
                await expect(seatLine(watcherCard)).toHaveText(seatLabel(left - 1, total));
            });

            await test.step('cancel the seat through the confirm dialog', async () => {
                await cancelSeat(page, card);
                await expect(seatLine(card)).toHaveText(seatLabel(left, total));
                await expect(seatLine(watcherCard)).toHaveText(seatLabel(left, total));
            });
        } finally {
            // Leave the data as we found it even when an assertion above failed.
            if (await cancelButton.isVisible().catch(() => false)) {
                await cancelSeat(page, card).catch(() => undefined);
            }
        }
    } finally {
        await watcherContext.close();
    }
});
