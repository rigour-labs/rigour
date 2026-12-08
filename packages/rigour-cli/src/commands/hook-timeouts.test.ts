import { describe, expect, it } from 'vitest';
import { gateTimeout, PUSH_HOOK_TIMEOUT_S } from './hook-timeouts.js';

describe("the push gate's run in another profile's repository", () => {
    it('may take until a minute before the installed push hook times out, unless RIGOUR_PUSH_GATE_TIMEOUT_MS says otherwise', () => {
        expect(gateTimeout({})).toBe((PUSH_HOOK_TIMEOUT_S - 60) * 1000);
        expect(gateTimeout({})).toBeGreaterThan(110_000);
        expect(gateTimeout({ RIGOUR_PUSH_GATE_TIMEOUT_MS: '5000' })).toBe(5000);
        expect(gateTimeout({ RIGOUR_PUSH_GATE_TIMEOUT_MS: 'soon' })).toBe((PUSH_HOOK_TIMEOUT_S - 60) * 1000);
    });
});
