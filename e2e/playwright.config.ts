import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';

// Optional local credentials file (gitignored). Real environment variables win.
try {
    process.loadEnvFile(path.join(__dirname, '.env'));
} catch {
    // No e2e/.env: rely on the environment.
}

export default defineConfig({
    testDir: './tests',
    globalSetup: './global-setup.ts',
    // One test that books and cancels a real seat: never run it in parallel with itself.
    fullyParallel: false,
    workers: 1,
    forbidOnly: !!process.env.CI,
    retries: process.env.CI ? 1 : 0,
    timeout: 90_000,
    expect: { timeout: 10_000 },
    reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : [['list'], ['html', { open: 'on-failure' }]],
    use: {
        baseURL: process.env.E2E_BASE_URL || 'http://localhost:5173',
        trace: 'retain-on-failure',
        screenshot: 'only-on-failure',
        video: 'retain-on-failure',
    },
    projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
