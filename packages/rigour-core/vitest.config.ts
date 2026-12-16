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
        // Windows runners spawn processes and touch files several times slower; tests that run every gate or a
        // real git repository pass the 5s default elsewhere and exceed it there. A real hang still fails on Linux and macOS.
        testTimeout: process.platform === 'win32' ? 30_000 : 5_000,
        // Setup hooks that build repositories, synthetic graphs or stores pass vitest's 10 s default on slower runners.
        hookTimeout: process.platform === 'win32' ? 60_000 : 30_000,
    },
});
