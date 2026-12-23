import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readThread, updateAutomaticIndexForFiles } from '@rigour-labs/core';
import { briefCommand, briefFileArgumentRefusal, hooksBriefCommand, hooksBriefFileCommand } from './brief.js';
import { hooksCheckCommand, hooksInitCommand } from './hooks.js';

let repo: string;
const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
};
beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-cli-'));
    execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'feat/retry']);
    write('AGENTS.md', '- Every job in `src/jobs/` must take `withLock()` before its first read; a job that reads first double-sends.\n');
    write('src/jobs/retry.ts', 'export async function retryJob() {}\n');
    execFileSync('git', ['-C', repo, 'add', '-A']);
    delete process.env.RIGOUR_BRIEF;
});
afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.RIGOUR_BRIEF;
    fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('the prompt hook', () => {
    const payload = (session: string, prompt = 'make the jobs retry with backoff') => JSON.stringify({ cwd: repo, session_id: session, prompt, hook_event_name: 'UserPromptSubmit' });

    it("briefs from the session's first prompt, once per session, as context Claude Code adds", async () => {
        const reply = JSON.parse(await hooksBriefCommand(payload('s1'), '/'));
        expect(reply.hookSpecificOutput.hookEventName).toBe('UserPromptSubmit');
        expect(reply.hookSpecificOutput.additionalContext).toContain('1. [must] Every job in `src/jobs/` must take `withLock()`');
        expect(await hooksBriefCommand(payload('s1', 'now add tests'), '/')).toBe(''); // never twice in a session
        expect(await hooksBriefCommand(payload('s2'), '/')).not.toBe(''); // a new session is briefed
        expect(readThread(repo)?.events.map(e => [e.kind, e.session, e.agent])).toEqual([['brief', 's1', 'claude'], ['brief', 's2', 'claude']]);
    });

    it('briefs a session that started in a subfolder, once, by the repository\'s own settings', async () => {
        const fromSub = (session: string) => JSON.stringify({ cwd: path.join(repo, 'src', 'jobs'), session_id: session, prompt: 'make the jobs retry with backoff', hook_event_name: 'UserPromptSubmit' });
        expect(JSON.parse(await hooksBriefCommand(fromSub('s9'), '/')).hookSpecificOutput.additionalContext).toContain('must take `withLock()`');
        expect(await hooksBriefCommand(payload('s9'), '/')).toBe(''); // the same session from the root: already briefed
        write('rigour.yml', 'version: 1\nbrief:\n  enabled: false\n');
        expect(await hooksBriefCommand(fromSub('s10'), '/')).toBe(''); // the team's switch at the root holds in a subfolder
    });

    it('says nothing when the team or the person switched briefings off, or the payload is not a session', async () => {
        write('rigour.yml', 'version: 1\nbrief:\n  enabled: false\n');
        expect(await hooksBriefCommand(payload('s1'), '/')).toBe('');
        fs.rmSync(path.join(repo, 'rigour.yml'));
        process.env.RIGOUR_BRIEF = '0';
        expect(await hooksBriefCommand(payload('s2'), '/')).toBe('');
        delete process.env.RIGOUR_BRIEF;
        expect(await hooksBriefCommand('not json', '/')).toBe('');
        expect(await hooksBriefCommand(JSON.stringify({ cwd: repo, prompt: 'x' }), '/')).toBe('');
        expect(readThread(repo)?.events ?? []).toEqual([]);
    });

    it('caps the briefing at the max_items the team set', async () => {
        write('AGENTS.md', Array.from({ length: 8 }, (_, i) => `- Every job in \`src/jobs/\` must call \`step${i}()\` before \`retryJob\` reads.\n`).join('\n'));
        write('rigour.yml', 'version: 1\nbrief:\n  max_items: 3\n');
        const text = JSON.parse(await hooksBriefCommand(payload('s3', 'retry job'), '/')).hookSpecificOutput.additionalContext as string;
        expect(text.split('\n').filter(l => /^\d+\. /.test(l))).toHaveLength(3);
    });
});

describe('an empty briefing', () => {
    it('says outside git that there is no repository to read, and inside one that nothing applies yet', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-empty-'));
        const said = async () => {
            const out = vi.spyOn(console, 'log').mockImplementation(() => undefined);
            await briefCommand(dir, 'fix the retry', { files: 'src/a.ts' });
            const text = out.mock.calls.flat().join('\n').replace(/\x1b\[[0-9;]*m/g, '');
            out.mockRestore();
            return text;
        };
        try {
            expect(await said()).toMatch(/^Nothing to brief: this folder is not a git repository\./);
            execFileSync('git', ['init', '-q'], { cwd: dir });
            expect(await said()).toBe('Nothing to brief: no rule, lesson, build script or history of this repository applies to src/a.ts yet.');
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe('rigour hooks brief-file <file> at a terminal', () => {
    it('says the hook reads its payload on stdin and names the command that briefs one file', () => {
        expect(briefFileArgumentRefusal('src/retry.ts')).toBe("rigour hooks brief-file reads an agent's hook payload on stdin, not a file name. For the brief on src/retry.ts: rigour brief --files src/retry.ts");
    });
});

describe('the edit hook', () => {
    const edit = (session: string, file: string) => JSON.stringify({ cwd: repo, session_id: session, hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: path.join(repo, file) } });

    it("gives the team's word on a file the first time a session edits it, once per file per session", async () => {
        const first = JSON.parse(await hooksBriefFileCommand(edit('s1', 'src/jobs/retry.ts'), '/'));
        expect(first.hookSpecificOutput.hookEventName).toBe('PreToolUse');
        expect(first.hookSpecificOutput.additionalContext).toContain('Rigour, before you edit src/jobs/retry.ts');
        expect(first.hookSpecificOutput.additionalContext).toContain('1. [must] Every job in `src/jobs/` must take `withLock()`');
        expect(await hooksBriefFileCommand(edit('s1', 'src/jobs/retry.ts'), '/')).toBe(''); // the same file again
        expect(await hooksBriefFileCommand(edit('s2', 'src/jobs/retry.ts'), '/')).not.toBe(''); // another session
        expect(await hooksBriefFileCommand(edit('s1', 'README.md'), '/')).toBe(''); // nothing applies: nothing said
        expect(readThread(repo)?.events.map(e => [e.kind, e.file, e.session, e.items])).toEqual([['brief', 'src/jobs/retry.ts', 's1', 1], ['brief', 'src/jobs/retry.ts', 's2', 1], ['brief', 'README.md', 's1', 0]]);
    });

    it("gives a file's history and its guidance when no requirement rule or lesson names it, as the task's briefing would", async () => {
        const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
        const commit = (subject: string, files: string[]) => {
            for (const file of files) fs.appendFileSync(path.join(repo, file), `${subject}\n`);
            git('add', '-A');
            git('-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-qm', subject);
        };
        write('.github/copilot-instructions.md', '- `src/web`: The source code for the web front end\n');
        write('src/web/page.ts', '');
        write('src/web/page.test.ts', '');
        commit('feat: the page', ['src/web/page.ts', 'src/web/page.test.ts']);
        commit('fix(page): render once', ['src/web/page.ts', 'src/web/page.test.ts']);
        const context = JSON.parse(await hooksBriefFileCommand(edit('h1', 'src/web/page.ts'), '/')).hookSpecificOutput.additionalContext as string;
        expect(context.split('\n').slice(1)).toEqual([
            expect.stringMatching(/^1\. Past fixes here, read them before changing this code: `[0-9a-f]+` fix\(page\): render once \(\d{4}-\d\d-\d\d\)\. \(git log of `src\/web\/page\.ts`, last 2 commits\)$/),
            '2. Usually changes together with `src/web/page.ts`: `src/web/page.test.ts` (2 of 2 commits). Check whether your change needs them too. (git log of `src/web/page.ts`, last 2 commits)',
            '3. `src/web`: The source code for the web front end (.github/copilot-instructions.md)',
        ]);
    });

    it('says what an edit writes that exists already, on the first edit of a file and on a later one, and nothing for an edit that declares nothing new', async () => {
        const helper = 'export function formatMoney(cents: number): string {\n    return `$${(cents / 100).toFixed(2)}`;\n}\n';
        write('src/utils/money.ts', helper);
        await updateAutomaticIndexForFiles(repo, ['src/utils/money.ts']);
        const say = async (session: string, tool_input: object) => {
            const out = await hooksBriefFileCommand(JSON.stringify({ cwd: repo, session_id: session, hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: path.join(repo, 'src/receipt.ts'), ...tool_input } }), '/');
            return out ? JSON.parse(out).hookSpecificOutput.additionalContext as string : '';
        };
        expect(await say('r1', { content: `import x from 'x';\n${helper}` })).toContain('`formatMoney(cents: number): string` in src/utils/money.ts:1');
        expect(await say('r2', { new_string: 'const total = 1;' })).toBe('');
        expect(await say('r2', { new_string: 'total += 1;' })).toBe('');
        expect(await say('r2', { edits: [{ new_string: 'x' }, { new_string: helper }] })).toMatch(/^Rigour, on this edit of src\/receipt\.ts: `formatMoney` looks like it exists already/);
    });

    it('places a file being created in a new folder, and says nothing for a file of another repository inside this one', async () => {
        const created = JSON.parse(await hooksBriefFileCommand(edit('n1', 'src/jobs/new/sweep.ts'), '/'));
        expect(created.hookSpecificOutput.additionalContext).toContain('Rigour, before you edit src/jobs/new/sweep.ts');
        fs.mkdirSync(path.join(repo, 'vendor/other'), { recursive: true });
        execFileSync('git', ['-C', path.join(repo, 'vendor/other'), 'init', '-q']);
        expect(await hooksBriefFileCommand(edit('n1', 'vendor/other/src/jobs/x.ts'), '/')).toBe('');
    });

    it('says nothing for a file outside the repository, a bad payload, or when briefings are switched off', async () => {
        expect(await hooksBriefFileCommand(JSON.stringify({ cwd: repo, session_id: 's1', tool_input: { file_path: '/etc/hosts' } }), '/')).toBe('');
        expect(await hooksBriefFileCommand('not json', '/')).toBe('');
        expect(await hooksBriefFileCommand(JSON.stringify({ cwd: repo, tool_input: { file_path: 'src/jobs/retry.ts' } }), '/')).toBe('');
        process.env.RIGOUR_BRIEF = 'off';
        expect(await hooksBriefFileCommand(edit('s3', 'src/jobs/retry.ts'), '/')).toBe('');
        delete process.env.RIGOUR_BRIEF;
        write('rigour.yml', 'version: 1\nbrief:\n  enabled: false\n');
        expect(await hooksBriefFileCommand(edit('s4', 'src/jobs/retry.ts'), '/')).toBe('');
        expect(readThread(repo)?.events ?? []).toEqual([]);
    });
});

describe('the DLP pre-tool hook with --brief', () => {
    it("adds the file's briefing to its own answer on a first edit, and nothing on other tools or later edits", async () => {
        const out: string[] = [];
        vi.spyOn(process.stdout, 'write').mockImplementation((chunk: any) => (out.push(String(chunk)), true));
        vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
        const run = async (tool: string, session: string) => {
            out.length = 0;
            await hooksCheckCommand(repo, { mode: 'dlp', brief: true, files: JSON.stringify({ cwd: repo, session_id: session, tool_name: tool, tool_input: { file_path: path.join(repo, 'src/jobs/retry.ts') } }) });
            return JSON.parse(out.join(''));
        };
        const first = await run('Edit', 'd1');
        expect(first.status).toBe('clean'); // the DLP answer is unchanged
        expect(first.hookSpecificOutput).toMatchObject({ hookEventName: 'PreToolUse', additionalContext: expect.stringContaining('Rigour, before you edit src/jobs/retry.ts') });
        expect((await run('Edit', 'd1')).hookSpecificOutput).toBeUndefined(); // briefed once in the session
        expect((await run('Read', 'd2')).hookSpecificOutput).toBeUndefined(); // not an edit
        out.length = 0;
        await hooksCheckCommand(repo, { mode: 'dlp', files: JSON.stringify({ cwd: repo, session_id: 'd3', tool_name: 'Edit', tool_input: { file_path: path.join(repo, 'src/jobs/retry.ts') } }) });
        expect(JSON.parse(out.join('')).hookSpecificOutput).toBeUndefined(); // without --brief, DLP only
    });
});

describe('rigour brief', () => {
    it('prints the briefing as JSON for a goal and files', async () => {
        const out: string[] = [];
        vi.spyOn(console, 'log').mockImplementation((line: unknown) => void out.push(String(line)));
        expect(await briefCommand(repo, 'retry', { files: 'src/jobs/retry.ts', json: true })).toBe(0);
        expect(JSON.parse(out.join('\n'))).toMatchObject({ goal: 'retry', files: ['src/jobs/retry.ts'], items: [{ kind: 'rule', requirement: true, cite: 'AGENTS.md' }] });
    });

    it('gives the same items as JSON as it prints as text, and the JSON carries that very text', async () => {
        // A repository with history and guidance but no team record: the briefing a cold start gets.
        const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
        git('-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'feat: jobs');
        write('package.json', JSON.stringify({ scripts: { test: 'vitest run' } }));
        write('src/jobs/retry.ts', 'export async function retryJob() { return 1; }\n');
        write('src/jobs/retry.test.ts', 'test\n');
        git('add', '-A');
        git('-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fix(jobs): retry once');
        const out: string[] = [];
        vi.spyOn(console, 'log').mockImplementation((line: unknown) => void out.push(String(line)));
        vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
        const run = async (json: boolean) => {
            out.length = 0;
            expect(await briefCommand(repo, 'make the retry job back off', { files: 'src/jobs/retry.ts', ...(json ? { json } : {}) })).toBe(0);
            return out.join('\n');
        };
        const text = await run(false);
        const json = JSON.parse(await run(true));
        const lines = text.split('\n').filter(l => /^\d+\. /.test(l));
        expect(json.items.length).toBe(3);
        expect(lines).toHaveLength(json.items.length);
        json.items.forEach((item: { text: string; cite: string }, i: number) => expect(lines[i]).toContain(`${item.text} (${item.cite})`));
        expect(json.text).toBe(text);
        expect(json.items.map((i: { kind: string }) => i.kind)).toEqual(['rule', 'commands', 'fix']);
    });

    it('offline, briefs without the pull request goal and says why, without asking GitHub', async () => {
        vi.stubEnv('RIGOUR_OFFLINE', '1');
        vi.stubEnv('GH_HOST', '');
        vi.stubEnv('GITHUB_API_URL', '');
        const said: string[] = [];
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => { said.push(String(chunk)); return true; });
        try {
            expect(await briefCommand(repo, undefined, { files: 'src/jobs/retry.ts', json: true })).toBe(0);
            expect(said.join('')).toContain('Brief: no pull request goal read (RIGOUR_OFFLINE=1: not contacting github.com');
        } finally {
            vi.unstubAllEnvs();
        }
    });
});

describe('rigour hooks init --brief', () => {
    it('installs the prompt hook only when asked', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        await hooksInitCommand(repo, { tool: 'claude' });
        const plain = JSON.parse(fs.readFileSync(path.join(repo, '.claude/settings.json'), 'utf8')).hooks;
        expect(plain.UserPromptSubmit).toBeUndefined();
        expect(plain.PreToolUse.some((h: any) => h.matcher === 'Write|Edit|MultiEdit')).toBe(false);
        await hooksInitCommand(repo, { tool: 'claude', brief: true, force: true });
        const hook = JSON.parse(fs.readFileSync(path.join(repo, '.claude/settings.json'), 'utf8')).hooks.UserPromptSubmit;
        expect(hook[0].hooks[0].command).toMatch(/ brief$/);
        expect(hook[0].hooks[0].timeout).toBe(20);
        // DLP on (the default): the DLP hook, which already runs before every tool, briefs too; no second process per edit.
        const pre = JSON.parse(fs.readFileSync(path.join(repo, '.claude/settings.json'), 'utf8')).hooks.PreToolUse;
        expect(pre.some((h: any) => h.matcher === 'Write|Edit|MultiEdit')).toBe(false);
        expect(pre.find((h: any) => h.matcher === 'Write|Edit|MultiEdit|NotebookEdit|Bash|Read').hooks[0].command).toMatch(/--mode dlp --stdin --brief$/);
        // DLP off: an edit hook of its own.
        await hooksInitCommand(repo, { tool: 'claude', brief: true, dlp: false, force: true });
        const own = JSON.parse(fs.readFileSync(path.join(repo, '.claude/settings.json'), 'utf8')).hooks.PreToolUse.find((h: any) => h.matcher === 'Write|Edit|MultiEdit');
        expect(own.hooks[0].command).toMatch(/ brief-file$/);
    });
});
