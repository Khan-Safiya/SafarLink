/**
 * The variables the e2e run needs. Shared by global-setup.ts and the specs so both agree
 * on when to skip.
 */
export const REQUIRED_ENV = [
    'E2E_CLERK_USER_USERNAME',
    'E2E_CLERK_USER_PASSWORD',
    'CLERK_SECRET_KEY',
    'CLERK_PUBLISHABLE_KEY',
] as const;

/** Names of required variables that are unset or empty. */
export function missingEnv(): string[] {
    return REQUIRED_ENV.filter((name) => !process.env[name]?.trim());
}

export const SKIP_MESSAGE = (missing: string[]) =>
    `E2E skipped: set ${missing.join(', ')} (see e2e/README.md). ` +
    'The test needs a Clerk dev instance and a username+password test user.';
