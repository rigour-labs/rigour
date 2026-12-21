import { Readable } from 'stream';
import { describe, expect, it } from 'vitest';
import { hookTarget } from './hook-target.js';

const stream = (text: string) => Readable.from([Buffer.from(text)]);
const payload = JSON.stringify({ cwd: '/work/globex/api', session_id: 's1' });

describe("the repository a hook's profile comes from", () => {
    it("is the one its payload names, wherever the hook started, and the payload is kept for the command", async () => {
        for (const args of [['hooks', 'brief'], ['hooks', 'brief-file'], ['hooks', 'stop'], ['hooks', 'push'], ['hooks', 'check', '--mode', 'dlp', '--stdin', '--brief']]) {
            expect(await hookTarget(args, '/work/acme/api', {}, stream(payload)), args.join(' ')).toEqual({ dir: '/work/globex/api', stdin: payload });
        }
    });

    it("is the agent's project with --if-enabled, as that guard reads it; where the hook started without a payload cwd", async () => {
        expect((await hookTarget(['hooks', 'brief-file', '--if-enabled'], '/x', { CLAUDE_PROJECT_DIR: '/work/acme/api' }, stream(payload))).dir).toBe('/work/acme/api');
        expect((await hookTarget(['hooks', 'brief'], '/work/acme/api', {}, stream('not json'))).dir).toBe('/work/acme/api');
    });

    it("takes the payload Rigour's launcher already read from stdin (to answer --if-enabled), instead of reading it again", async () => {
        const drained = stream('');
        expect(await hookTarget(['hooks', 'push', '--if-enabled'], '/x', {}, drained, payload)).toEqual({ dir: '/work/globex/api', stdin: payload });
    });

    it('reads no stdin for --help, which is printed at once while the agent or terminal keeps stdin open', async () => {
        const open = new Readable({ read() { /* never ends */ } });
        for (const args of [['hooks', 'stop', '--help'], ['hooks', 'brief', '-h']]) expect(await hookTarget(args, '/work/acme/api', {}, open)).toEqual({ dir: '/work/acme/api' });
    });

    it('reads no stdin for a command or hook that takes no payload', async () => {
        for (const args of [['brief'], ['hooks', 'push', '--git'], ['hooks', 'check', '--files', 'a.ts'], ['hooks', 'init']]) {
            expect(await hookTarget(args, '/work/acme/api', {}, stream(payload)), args.join(' ')).toEqual({ dir: '/work/acme/api' });
        }
    });
});
