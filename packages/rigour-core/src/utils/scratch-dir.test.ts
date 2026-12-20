import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, it, vi } from 'vitest';
import { scratchDir } from './scratch-dir.js';

describe('scratch folders', () => {
    it('makes a folder in the temporary directory and removes it, twice harmlessly', () => {
        const scratch = scratchDir('rigour-scratch-test-');
        expect(scratch.dir.startsWith(path.join(os.tmpdir(), 'rigour-scratch-test-'))).toBe(true);
        fs.writeFileSync(path.join(scratch.dir, 'a.txt'), 'x');
        scratch.remove();
        expect(fs.existsSync(scratch.dir)).toBe(false);
        expect(() => scratch.remove()).not.toThrow();
    });

    it('removes the folder on Ctrl-C while it is still in use, and leaves no SIGINT listener once removed', () => {
        const before = process.listenerCount('SIGINT');
        const scratch = scratchDir('rigour-scratch-test-');
        expect(process.listenerCount('SIGINT')).toBe(before + 1);
        // What on-termination.ts runs on a signal, without exiting the test process.
        const onSignal = process.listeners('SIGINT').at(-1) as (signal: NodeJS.Signals) => void;
        const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
        onSignal('SIGINT');
        expect(exit).toHaveBeenCalledWith(130);
        expect(fs.existsSync(scratch.dir)).toBe(false);
        scratch.remove();
        expect(process.listenerCount('SIGINT')).toBe(before);
        exit.mockRestore();
    });
});
