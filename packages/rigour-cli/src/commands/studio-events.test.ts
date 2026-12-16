import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { followStudioEvents } from './studio-events.js';

describe('Studio event stream', () => {
    let dir: string;
    let events: string;
    beforeEach(async () => {
        dir = await mkdtemp(path.join(tmpdir(), 'rigour-studio-events-'));
        events = path.join(dir, 'events.jsonl');
    });
    afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

    it('delivers every event in a poll, including approval requests followed by other events', async () => {
        const read = followStudioEvents(events);
        const approval = '{"type":"interception_requested"}';
        const audit = '{"type":"tool_call"}';
        await writeFile(events, audit + '\n');
        expect(await read()).toEqual([audit]);
        await appendFile(events, approval + '\n' + audit + '\n');
        expect(await read()).toEqual([approval, audit]);
        expect(await read()).toEqual([]);
    });

    it('waits for the newline and preserves UTF-8 split across writes', async () => {
        const read = followStudioEvents(events);
        await expect(read()).rejects.toMatchObject({ code: 'ENOENT' });
        const event = '{"command":"echo café"}';
        const bytes = Buffer.from(event + '\n');
        const split = bytes.indexOf(0xc3) + 1;
        await writeFile(events, bytes.subarray(0, split));
        expect(await read()).toEqual([]);
        await appendFile(events, bytes.subarray(split));
        expect(await read()).toEqual([event]);
    });
});
