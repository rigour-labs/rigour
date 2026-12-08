/**
 * One file of another profile's repository driven through every way into Rigour from this profile's side: the hooks
 * (check, brief, brief-file, stop, push), the CLI (check, scan, review --files) and the MCP tools (check, hooks_check,
 * review, index, remember). Whatever refuses it or skips it at the door, nothing about it may land in this profile's home
 * or in that repository's own .rigour: every place Rigour keeps something about a repository checks it is this run's
 * (assertOwnRepository). See profile-isolation.test.ts for the machine.
 */
import fs from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Machine, mcpCalls } from './test/profile-machine.js';

let m: Machine;
let acme: string;
let globex: string;
let homeAcme: string;

/** Every file under `dir` whose bytes hold `text`, relative to the machine's root. */
function holding(dir: string, text: string): string[] {
    if (!fs.existsSync(dir)) return [];
    return (fs.readdirSync(dir, { recursive: true }) as string[]).map(f => path.join(dir, f))
        .filter(f => fs.statSync(f).isFile() && fs.readFileSync(f).includes(text)).map(f => path.relative(m.root, f));
}

beforeEach(() => {
    m = new Machine();
    acme = m.repo('work/acme/api', 'https://github.com/acme/api');
    globex = m.repo('work/globex/api', 'https://github.com/globex/api');
    homeAcme = m.at('homes', 'acme');
    m.profiles([
        { name: 'acme', match: [m.at('work', 'acme')], home: homeAcme },
        { name: 'globex', match: [m.at('work', 'globex')], home: m.at('homes', 'globex') },
    ]);
    fs.writeFileSync(path.join(acme, 'rigour.yml'), 'version: 1\n');
    fs.writeFileSync(path.join(globex, 'src', 'secret.ts'), 'export const url = "postgresql://admin:s3cr3tPassw0rd@db.internal:5432/orders";\n');
});
afterEach(() => m.remove());

describe("a file of another profile's repository, through every entry", () => {
    it("leaves nothing about it in this profile's home or in that repository's .rigour", async () => {
        const file = path.join(globex, 'src', 'secret.ts');
        const payload = (event: string, extra: Record<string, unknown>) => JSON.stringify({ cwd: acme, session_id: 'sink-1', hook_event_name: event, ...extra });
        const edit = payload('PostToolUse', { tool_name: 'Edit', tool_input: { file_path: file } });
        m.run(acme, ['hooks', 'check', '--stdin'], { input: edit });
        m.run(acme, ['hooks', 'brief'], { input: payload('UserPromptSubmit', { prompt: `fix ${file}` }) });
        m.run(acme, ['hooks', 'brief-file'], { input: payload('PreToolUse', { tool_name: 'Edit', tool_input: { file_path: file } }) });
        m.run(acme, ['hooks', 'stop'], { input: payload('Stop', {}) });
        for (const args of [['check', file], ['scan', file], ['review', '--files', file]]) m.run(acme, args);
        await mcpCalls(m, acme, [
            ['rigour_check', { files: [file] }],
            ['rigour_hooks_check', { files: [file] }],
            ['rigour_review', { files: [file] }],
            ['rigour_index', { output: path.join(globex, '.rigour', 'patterns.json') }],
            ['rigour_remember', { cwd: globex, key: 'globex_db', value: 'the orders database' }],
        ]);
        expect(holding(homeAcme, 'secret.ts')).toEqual([]);
        expect(holding(homeAcme, 'globex')).toEqual([]);
        expect(holding(path.join(acme, '.rigour'), 'secret.ts')).toEqual([]);
        expect(fs.existsSync(path.join(globex, '.rigour'))).toBe(false);

        // The push gate runs in globex's repository under globex's own profile: what it keeps is in globex's home.
        m.run(acme, ['hooks', 'push'], { input: payload('PreToolUse', { tool_use_id: 'call-sink', tool_name: 'Bash', tool_input: { command: `git -C ${globex} push origin main` } }) });
        expect(holding(homeAcme, 'globex')).toEqual([]);
        expect(holding(homeAcme, 'secret.ts')).toEqual([]);
    }, 180_000);
});
