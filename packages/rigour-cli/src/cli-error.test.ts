import { afterEach, describe, expect, it, vi } from 'vitest';
import { reportUncaught } from './cli-error.js';

afterEach(() => vi.restoreAllMocks());

describe('a command that throws', () => {
    it('ends with one readable line and exit 1, never the stack', () => {
        const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const error = new Error('could not list merged pull requests: dial tcp: connection refused\nmore detail');
        expect(reportUncaught(error, {})).toBe(1);
        const printed = err.mock.calls.flat().map(String).join('\n');
        expect(printed).toContain('rigour: could not list merged pull requests: dial tcp: connection refused');
        expect(printed).not.toContain('more detail');
        expect(printed).not.toContain('at ');
    });

    it('prints the stack under RIGOUR_DEBUG', () => {
        const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        reportUncaught(new Error('boom'), { RIGOUR_DEBUG: '1' });
        expect(err.mock.calls.flat().map(String).join('\n')).toContain('cli-error.test.ts');
    });

    it('reads a thrown string or an empty message', () => {
        const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        reportUncaught('offline', {});
        reportUncaught(new TypeError(''), {});
        const printed = err.mock.calls.flat().map(String).join('\n');
        expect(printed).toContain('rigour: offline');
        expect(printed).toContain('rigour: TypeError');
    });
});
