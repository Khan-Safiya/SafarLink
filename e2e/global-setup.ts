import { clerkSetup } from '@clerk/testing/playwright';
import { missingEnv, SKIP_MESSAGE } from './env';

/**
 * Fetches a Clerk testing token (needs CLERK_SECRET_KEY + CLERK_PUBLISHABLE_KEY) and exposes it
 * to the workers as CLERK_FAPI / CLERK_TESTING_TOKEN. Without credentials it does nothing, and
 * every spec skips itself with the same message.
 */
export default async function globalSetup(): Promise<void> {
    const missing = missingEnv();
    if (missing.length > 0) {
        console.warn(SKIP_MESSAGE(missing));
        return;
    }
    // dotenv: false — playwright.config.ts already loaded e2e/.env, and clerkSetup's own loader
    // would read whatever .env sits in the current directory.
    await clerkSetup({ publishableKey: process.env.CLERK_PUBLISHABLE_KEY, dotenv: false });
}
