import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const core = vi.hoisted(() => ({
    prepare: vi.fn(),
    findEngine: vi.fn(),
}));
vi.mock('@rigour-labs/core', () => ({
    SidecarProvider: class {
        prepare = core.prepare;
        findEngine = core.findEngine;
    },
}));

const { deepCommand } = await import('./deep.js');

describe('rigour deep pull', () => {
    beforeEach(() => {
        vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('prepares the engine and explains how to provide the model', async () => {
        core.prepare.mockResolvedValue(undefined);
        core.findEngine.mockResolvedValue({ path: '/home/.rigour/bin/llama-b5604/llama-cli', version: '5604' });
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

        await deepCommand.parseAsync(['pull'], { from: 'user' });
        expect(process.exit).toHaveBeenCalledWith(0);
        expect(log.mock.calls.flat().join('\n')).toContain('llama.cpp 5604');
        expect(log.mock.calls.flat().join('\n')).toContain('--model-path');
    });

    it('fails if the engine cannot be verified', async () => {
        core.prepare.mockResolvedValue(undefined);
        core.findEngine.mockResolvedValue(null);
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        await deepCommand.parseAsync(['pull', '--pro'], { from: 'user' });
        expect(process.exit).toHaveBeenCalledWith(3);
    });

    it('exits 3 with the reason when the engine cannot be installed', async () => {
        core.prepare.mockRejectedValue(new Error('HTTP 404 for https://github.com/...'));
        const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);

        await deepCommand.parseAsync(['pull', '--pro'], { from: 'user' });
        expect(process.exit).toHaveBeenCalledWith(3);
        expect(error.mock.calls.flat().join('\n')).toContain('HTTP 404');
    });
});
