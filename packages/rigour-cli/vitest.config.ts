import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        // The sources only: vitest 4 no longer leaves dist/ out by default, and a build there holds compiled copies of the tests.
        include: ['src/**/*.test.ts'],
        setupFiles: ['./vitest.setup.ts'],
        // Every temporary folder of the run goes into one folder of its own, removed when the run ends, even after a failure.
        globalSetup: ['../../scripts/test/vitest-temp-root.mjs'],
        // Child processes, not worker threads: each test file gets a whole process, so nothing a file leaves open (a
        // database, a native module) is torn down under it, and a crash stays in that file.
        pool: 'forks',
        // Init tests exercise package discovery and file scaffolding. They can exceed Vitest's 5s default when all
        // workspace packages test concurrently in CI, and Windows runners spawn processes several times slower again.
        testTimeout: process.platform === 'win32' ? 30_000 : 15_000,
        // Setup hooks build real repositories, profiles and stores (profile-isolation suites); slower runners pass vitest's 10 s default.
        hookTimeout: process.platform === 'win32' ? 60_000 : 30_000,
        deps: {
            external: ['@xenova/transformers', 'sharp'],
        },
    },
});
