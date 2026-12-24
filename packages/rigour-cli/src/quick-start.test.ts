import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { describe, expect, it } from 'vitest';
import { keepCompiled, onlyNotes, startIn } from './quick-start.js';

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist/bin.js');
const temp = (name: string) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), name)));
const DLP = ['hooks', 'check', '--mode', 'dlp', '--stdin', '--brief'];
const call = (tool: string, event = 'PreToolUse') => JSON.stringify({ hook_event_name: event, tool_name: tool, session_id: 's', tool_input: { file_path: 'a.ts' } });

describe('how fast a hook starts', () => {
    it('answers a read at once and notes it behind the agent\'s back; anything that can be refused is waited for', () => {
        expect(onlyNotes(DLP, call('Read'), {})).toBe(true);
        for (const tool of ['Write', 'Edit', 'Bash', 'NotebookEdit']) expect(onlyNotes(DLP, call(tool), {}), tool).toBe(false);
        expect(onlyNotes(DLP, call('Read', 'PostToolUse'), {})).toBe(false);
        expect(onlyNotes(['hooks', 'check', '--stdin'], call('Read'), {})).toBe(false);
        expect(onlyNotes(DLP, 'not json', {})).toBe(false);
        expect(onlyNotes(DLP, undefined, {})).toBe(false);
        expect(onlyNotes(DLP, call('Read'), { RIGOUR_HOOK_DEFERRED: '1' })).toBe(false); // the one in the background does the work
    });

    it('still notes the read, after it answered, and holds no folder of the repository meanwhile', async () => {
        const home = temp('quick-read-');
        const cwd = temp('quick-repo-');
        const payload = JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Read', session_id: 's', cwd, tool_input: { file_path: path.join(cwd, 'a.ts') } });
        const ran = spawnSync(process.execPath, [BIN, ...DLP], { cwd, input: payload, encoding: 'utf8', env: { ...process.env, RIGOUR_HOME: home } });
        expect(ran).toMatchObject({ status: 0, stdout: '', stderr: '' });
        const noted = () => fs.existsSync(home) && fs.readdirSync(home, { recursive: true, encoding: 'utf8' }).concat(fs.readdirSync(cwd, { recursive: true, encoding: 'utf8' }).map(f => path.join(cwd, f)))
            .map(f => path.resolve(home, f)).filter(f => f.endsWith('.jsonl') && fs.readFileSync(f, 'utf8').includes('a.ts'));
        await expect.poll(noted, { timeout: 30_000, interval: 200 }).toHaveLength(1);
        expect(startIn(payload)).toBe(os.homedir()); // Windows deletes no folder a process runs in
        expect(startIn('{"tool_name":"Read"}')).toBe(process.cwd());
    }, 40_000);

    it('keeps what Node compiled in Rigour\'s home, for this version only, and only where that home is', () => {
        const home = path.join(temp('quick-home-'), '.rigour');
        const run = (into: string) => spawnSync(process.execPath, [BIN, '--version'], { encoding: 'utf8', env: { ...process.env, RIGOUR_HOME: into, NODE_COMPILE_CACHE: undefined } });
        fs.mkdirSync(path.join(home, 'compiled', '0.0.1'), { recursive: true });
        expect(run(home).status).toBe(0);
        const kept = fs.readdirSync(path.join(home, 'compiled'));
        expect(kept).toHaveLength(1);
        expect(kept).not.toContain('0.0.1');
        expect(fs.readdirSync(path.join(home, 'compiled', kept[0])).length).toBeGreaterThan(0);
        const none = path.join(home, 'not-there');
        expect(run(none).status).toBe(0);
        expect(fs.existsSync(path.join(none, 'compiled'))).toBe(false);
    });

    it('starts all the same where nothing can be kept', () => {
        const home = temp('quick-file-');
        fs.writeFileSync(path.join(home, 'compiled'), 'a file in the way');
        fs.chmodSync(home, 0o500);
        expect(() => keepCompiled('1.0.0', home)).not.toThrow();
        fs.chmodSync(home, 0o700);
    });
});
