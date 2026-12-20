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
