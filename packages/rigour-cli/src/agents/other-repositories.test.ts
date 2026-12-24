import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hooksPushCommand } from '../commands/hooks-push.js';
import { hooksStopCommand } from '../commands/hooks-stop.js';
import { readAgentEvent } from './event.js';
import { otherRepositories } from './other-repositories.js';

const SHOP = 'export const send = (order) => post({\n  loyalty_tier: order.tier,\n  gift_wrap_note: order.note,\n});\n';

let work: string;
let shop: string;
const git = (dir: string, ...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

function repository(name: string, files: Record<string, string>): string {
    const dir = path.join(work, name);
    for (const [file, text] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
        fs.writeFileSync(path.join(dir, file), text);
    }
    git(dir, 'init', '-q', '-b', 'main');
    git(dir, 'config', 'user.email', 'a@b.c');
    git(dir, 'config', 'user.name', 'A');
    git(dir, 'config', 'commit.gpgsign', 'false');
    git(dir, 'remote', 'add', 'origin', `git@github.com:acme/${name}.git`);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'start');
    return dir;
}

beforeEach(() => {
    for (const name of ['CI', 'GITHUB_ACTIONS']) vi.stubEnv(name, ''); // a CI run has this repository alone, so nothing is followed there
    vi.stubEnv('RIGOUR_OFFLINE', '1');
    work = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'other-repos-'));
    shop = repository('shop', { 'src/orders.js': SHOP, 'rigour.yml': 'version: 1\n' });
    repository('warehouse', { 'jobs/pack.py': 'def pack(row):\n    return row["gift_wrap_note"]\n' });
    git(shop, 'switch', '-q', '-c', 'feat/wrap');
});
afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const edit = async (toolName: string, input: Record<string, unknown>, session = 's1') => {
    const event = readAgentEvent(JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: toolName, cwd: shop, session_id: session, tool_input: input }), shop)!;
    return (await otherRepositories(event))?.context;
};
const file = () => path.join(shop, 'src/orders.js');
const TELLS = 'Rigour, on this edit of src/orders.js: it reaches another repository. `gift_wrap_note`, which this edit takes out, is used in warehouse/jobs/pack.py:2.';

describe('the brief on an edit', () => {
    it('says where a name it takes out is used, once in a session, whichever way the agent edits', async () => {
        const renamed = { file_path: file(), old_string: '  gift_wrap_note: order.note,', new_string: '  gift_message: order.note,' };
        expect(await edit('Edit', renamed)).toEqual([TELLS]);
        expect(await edit('Edit', renamed)).toBeUndefined();
        expect(await edit('Write', { file_path: file(), content: SHOP.replace('gift_wrap_note', 'gift_message') }, 's2')).toEqual([TELLS]);
        expect(await edit('apply_patch', { command: '*** Begin Patch\n*** Update File: src/orders.js\n@@\n-  gift_wrap_note: order.note,\n+  gift_message: order.note,\n*** End Patch' }, 's3')).toEqual([TELLS]);
    });

    it('says where a name it brings in is used already, so both sides match', async () => {
        fs.writeFileSync(file(), SHOP.replace('  gift_wrap_note: order.note,\n', ''));
        expect((await edit('Edit', { file_path: file(), old_string: '});', new_string: '  gift_wrap_note: order.note,\n});' }))?.[0]).toContain('`gift_wrap_note`, new here, is already used in warehouse/jobs/pack.py:2: match it there');
    });

    it('is quiet on an edit that changes no shared name, on one of several uses, and where the team turned it off', async () => {
        expect(await edit('Edit', { file_path: file(), old_string: 'order.note', new_string: 'order.text' })).toBeUndefined();
        const gone = { file_path: file(), old_string: '  gift_wrap_note: order.note,\n', new_string: '' };
        fs.writeFileSync(path.join(shop, 'src/other.js'), 'read(x.gift_wrap_note);\n');
        expect(await edit('Edit', gone)).toBeUndefined();
        fs.rmSync(path.join(shop, 'src/other.js'));
        git(shop, 'switch', '-q', 'main'); // a looser setting counts once it is on the base
        fs.writeFileSync(path.join(shop, 'rigour.yml'), 'version: 1\nreview:\n  other_repositories: false\n');
        git(shop, 'commit', '-qam', 'off');
        git(shop, 'switch', '-q', '-c', 'feat/after');
        expect(await edit('Edit', gone)).toBeUndefined();
    });
});

describe('as the agent finishes, and at a push', () => {
    const stop = (tool: 'claude' | 'codex', session: string) => hooksStopCommand(tool, JSON.stringify({ cwd: shop, session_id: session }), '/');
    beforeEach(() => fs.writeFileSync(file(), SHOP.replace('gift_wrap_note', 'gift_wrap_message')));

    it('tells Claude Code as context, holding nothing, once in a session', async () => {
        const reply = JSON.parse(await stop('claude', 's1'));
        expect(reply.decision).toBeUndefined();
        expect(reply.hookSpecificOutput).toMatchObject({ hookEventName: 'Stop' });
        expect(reply.hookSpecificOutput.additionalContext).toContain('`gift_wrap_note` is gone, now `gift_wrap_message` (src/orders.js:3), and is still used in warehouse/jobs/pack.py:2');
        expect(reply.hookSpecificOutput.additionalContext).toContain('a shared name can be a coincidence');
        fs.appendFileSync(file(), 'export const more = 1;\n');
        expect(await stop('claude', 's1')).not.toContain('gift_wrap_note');
    }, 60_000);

    it('tells Codex the one way it hears anything at a stop', async () => {
        expect(JSON.parse(await stop('codex', 's1'))).toMatchObject({ decision: 'block', reason: expect.stringContaining('still used in warehouse/jobs/pack.py:2') });
    }, 60_000);

    it('lets a push go, with the same word', async () => {
        git(shop, 'commit', '-qam', 'rename');
        const result = await hooksPushCommand(JSON.stringify({ cwd: shop, session_id: 's1', tool_input: { command: 'git push origin feat/wrap' } }), shop);
        expect(result.exitCode).toBe(0);
        expect(result.message).toContain('this push reaches other repositories (not blocking)');
        expect(result.message).toContain('warehouse/jobs/pack.py:2');
    }, 60_000);
});
