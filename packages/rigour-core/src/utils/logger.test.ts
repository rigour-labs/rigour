import { afterEach, describe, expect, it, vi } from 'vitest';
import { Logger, LogLevel } from './logger.js';

afterEach(() => {
    Logger.forgetWarnings();
    Logger.setLevel(LogLevel.INFO);
    vi.restoreAllMocks();
});

describe('Logger.warn', () => {
    it('prints an identical warning once per run, and a different one as well', () => {
        const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        Logger.warn('Skipping .rigour/rules/bad.json: not a valid learned rule');
        Logger.warn('Skipping .rigour/rules/bad.json: not a valid learned rule');
        Logger.warn('Skipping .rigour/rules/other.json: not a valid learned rule');
        expect(err).toHaveBeenCalledTimes(2);
    });

    it('prints it again after forgetWarnings, for the next run of a long-running server', () => {
        const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        Logger.warn('same');
        Logger.forgetWarnings();
        Logger.warn('same');
        expect(err).toHaveBeenCalledTimes(2);
    });

    it('does not count a warning the level hid as printed', async () => {
        const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        await Logger.atLeast(LogLevel.ERROR, async () => Logger.warn('hidden first'));
        Logger.warn('hidden first');
        expect(err).toHaveBeenCalledTimes(1);
    });
});

describe('Logger.into', () => {
    it("keeps every line the work logs, debug included, out of stderr and in the sink, and leaves other callers' output alone", async () => {
        const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const sink: string[] = [];
        await Logger.into(sink, async () => {
            Logger.info('Security Patterns Gate: Scanning 3 files');
            Logger.debug('detail');
            Logger.error('a gate crashed', new Error('boom'));
            await Logger.atLeast(LogLevel.WARN, async () => Logger.info('hidden by the inner level'));
        });
        expect(err).not.toHaveBeenCalled();
        expect(sink[0]).toBe('info: Security Patterns Gate: Scanning 3 files');
        expect(sink[1]).toBe('debug: detail');
        expect(sink[2]).toMatch(/^error: a gate crashed\nError: boom/);
        expect(sink).toHaveLength(3);
        Logger.info('outside');
        expect(err).toHaveBeenCalledTimes(1);
    });
});
