import { describe, expect, it, vi } from 'vitest';
import { readAgentEvent } from './event.js';
import { atMoment, joinSays } from './moments.js';

const event = readAgentEvent(JSON.stringify({ session_id: 's', cwd: '/r', hook_event_name: 'UserPromptSubmit', prompt: 'x' }), '/')!;

describe('the parts of a moment', () => {
    it('run in order and answer as one', async () => {
        expect(await atMoment(event, { prompt: [() => ({ context: ['brief'] }), () => undefined, async () => ({ context: ['plan'], toPerson: 'yes 1234' })], edit: [() => ({ deny: 'never' })] }))
            .toEqual({ context: ['brief', 'plan'], toPerson: 'yes 1234' });
    });

    it('a refusal outranks a question, and says every reason', () => {
        expect(joinSays([{ ask: 'a?' }, { deny: 'secret' }, { deny: 'outside' }])).toEqual({ deny: 'secret\n\noutside' });
        expect(joinSays([{ ask: 'a?' }, { ask: 'b?' }])).toEqual({ ask: 'a?' });
        expect(joinSays([])).toEqual({});
    });

    it('one that fails is said on stderr, and the others still speak', async () => {
        const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
        expect(await atMoment(event, { prompt: [() => { throw new Error('no index'); }, () => ({ context: ['still here'] })] })).toEqual({ context: ['still here'] });
        expect(stderr.mock.calls.join('')).toContain('no index');
        stderr.mockRestore();
    });
});
