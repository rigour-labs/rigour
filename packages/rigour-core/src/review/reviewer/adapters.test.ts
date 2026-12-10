import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { ADAPTERS, apiVendor, selectReviewers } from './adapters.js';

/** A real `codex exec --json` run (codex-cli 0.160.1), the warning's path shortened: the shape the adapter must read. */
const CODEX = [
    '{"type":"thread.started","thread_id":"01a11477-f9fd-7472-8d31-5863de4cbbdb"}',
    '{"type":"item.completed","item":{"id":"item_0","type":"error","message":"Codex is ignoring 1 unrecognized configuration setting. Check for typos or deprecated settings.\\n  user (~/.codex/config.toml)"}}',
    '{"type":"turn.started"}',
    '{"type":"item.completed","item":{"id":"item_2","type":"agent_message","text":"{\\"answers\\":[{\\"id\\":\\"a1\\",\\"call\\":\\"unsure\\",\\"evidence\\":\\"none\\"}]}"}}',
    '{"type":"turn.completed","usage":{"input_tokens":26565,"cached_input_tokens":13184,"cache_write_input_tokens":0,"output_tokens":24,"reasoning_output_tokens":0}}',
].join('\n');

describe('reading an agent CLI\'s answer', () => {
    it('takes Codex\'s last agent message, never a warning, and its tokens, the cached ones among them', () => {
        expect(ADAPTERS.codex.answer(CODEX)).toEqual({ text: '{"answers":[{"id":"a1","call":"unsure","evidence":"none"}]}', tokens: { input: 26565, output: 24, cacheRead: 13184 } });
    });

    it('takes Claude Code\'s result, its cost and its tokens', () => {
        const out = JSON.stringify({ result: '{"prior_points":[]}', total_cost_usd: 0.42, usage: { input_tokens: 10, cache_read_input_tokens: 900, cache_creation_input_tokens: 90, output_tokens: 300 } });
        expect(ADAPTERS.claude.answer(out)).toEqual({ text: '{"prior_points":[]}', costUsd: 0.42, tokens: { input: 1000, output: 300, cacheRead: 900, cacheWrite: 90 } }); // the cache's share of the input, kept apart
    });

    it('falls back to the raw output when it is not what the CLI usually prints', () => {
        expect(ADAPTERS.claude.answer('not json')).toEqual({ text: 'not json' });
        expect(ADAPTERS.codex.answer('plain text')).toEqual({ text: 'plain text' });
    });

    it("reads Claude Code's event stream: the answer and cost from its result, each turn's usage once, and what every tool call read", () => {
        const events = [
            { type: 'system', subtype: 'init' },
            { type: 'assistant', message: { id: 'm1', usage: { input_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 4000, output_tokens: 50 }, content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: '/work/full.diff' } }] } },
            { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'x'.repeat(1200) }] } },
            { type: 'assistant', message: { id: 'm2', usage: { input_tokens: 5, cache_read_input_tokens: 4000, cache_creation_input_tokens: 300, output_tokens: 20 }, content: [{ type: 'text', text: 'checking' }] } },
            { type: 'assistant', message: { id: 'm2', usage: { input_tokens: 5, cache_read_input_tokens: 4000, cache_creation_input_tokens: 300, output_tokens: 20 }, content: [{ type: 'tool_use', id: 't2', name: 'Grep', input: { pattern: 'preloadAll' } }] } },
            { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't2', content: [{ type: 'text', text: 'src/a.ts:3' }] }] } },
            { type: 'result', result: '{"prior_points":[]}', total_cost_usd: 0.31, usage: { input_tokens: 15, cache_read_input_tokens: 4000, cache_creation_input_tokens: 4300, output_tokens: 70 } },
        ];
        const answer = ADAPTERS.claude.answer(events.map(e => JSON.stringify(e)).join('\n'));
        expect(answer).toMatchObject({ text: '{"prior_points":[]}', costUsd: 0.31, tokens: { input: 8315, output: 70 } });
        expect(answer.trace).toEqual({
            turns: 2, // m2 arrived as two events: one turn, counted once
            usage: { input: 15, cacheRead: 4000, cacheWrite: 4300, output: 70 },
            calls: [
                { turn: 1, tool: 'Read', target: '/work/full.diff', resultChars: 1200 },
                { turn: 2, tool: 'Grep', target: 'preloadAll', resultChars: 10 },
            ],
        });
        expect(ADAPTERS.claude.args('p', undefined)).toEqual(expect.arrayContaining(['--output-format', 'stream-json', '--verbose']));
    });
});

describe('a judge reached through an API', () => {
    it('is told apart by its model\'s maker, so cross and full modes pair it with a different vendor', () => {
        expect(apiVendor({ model: 'anthropic/claude-sonnet-4.5' })).toBe('anthropic');
        expect(apiVendor({ model: 'gpt-5' })).toBe('openai');
        expect(apiVendor({ model: 'google/gemini-2.5-pro' })).toBe('google');
        expect(apiVendor({ model: 'qwen3-coder' })).toBe('other');
        expect(apiVendor({ model: 'qwen3-coder', vendor: 'openai' })).toBe('openai');
        const vendorOf = (name: string) => (name === 'api' ? 'openai' : ADAPTERS[name as 'claude'].vendor) as 'openai' | 'anthropic' | 'cursor';
        expect(selectReviewers(['claude', 'api'], 'cross', new Set(['anthropic']), new Set(['claude', 'api']), 2, vendorOf as any)).toEqual(['api']); // the author's vendor is skipped
        expect(selectReviewers(['claude', 'api'], 'full', new Set(), new Set(['claude', 'api']), 2, vendorOf as any)).toEqual(['claude', 'api']);
        expect(ADAPTERS.api.answer(JSON.stringify({ result: '{"prior_points":[]}', usage: { input: 10, cacheRead: 5, cacheWrite: 0, output: 3 }, cost_usd: 0.02, trace: { turns: 2, usage: {}, calls: [] } }))).toMatchObject({ text: '{"prior_points":[]}', costUsd: 0.02, tokens: { input: 15, output: 3 }, trace: { turns: 2 } });
        expect(ADAPTERS.codex.args('p', undefined, { reasoning: 'medium' })).toContain('model_reasoning_effort=medium');
        expect(ADAPTERS.codex.args('p', undefined)).toContain('model_reasoning_effort=high');
    });
});

describe('what a judge knows besides the repository', () => {
    it('launches claude with no memory file, auto-memory, user settings, hooks or MCP servers of its own', () => {
        expect(ADAPTERS.claude.env).toEqual({ CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' });
        const args = ADAPTERS.claude.args('p', undefined);
        expect(args.slice(args.indexOf('--setting-sources'), args.indexOf('--setting-sources') + 2)).toEqual(['--setting-sources', '']);
        expect(args).toEqual(expect.arrayContaining(['--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}']));
        expect(JSON.parse(args[args.indexOf('--settings') + 1])).toMatchObject({ hooks: {} });
        for (const v of ['2.1.285 (Claude Code)', '2.1.300', '2.2.0', '3.0.0']) expect(ADAPTERS.claude.outsideRepo!('/home/x', v)).toBeUndefined();
        expect(ADAPTERS.claude.outsideRepo!('/home/x', '2.1.284 (Claude Code)')).toBe('claude 2.1.284: memory isolation unverified and every built-in tool loaded (needs 2.1.285 or later)');
        expect(ADAPTERS.claude.outsideRepo!('/home/x', '2.0.999')).toContain('unverified');
        expect(ADAPTERS.claude.outsideRepo!('/home/x', '1.9.400')).toContain('unverified');
        expect(ADAPTERS.claude.outsideRepo!('/home/x', undefined)).toBe('claude (version unknown): memory isolation unverified and every built-in tool loaded (needs 2.1.285 or later)');
    });

    it("reads no settings file of the repository under review, whose apiKeyHelper or hooks would run on this machine", () => {
        // A reviewed repository's .claude/settings.json ran its apiKeyHelper, SessionStart and PreToolUse hooks under
        // `--setting-sources project`, with `--settings {"hooks":{}}` in place (Claude Code 2.1.332): no source is read now.
        for (const version of ['2.1.332 (Claude Code)', '2.1.284', undefined]) {
            const args = ADAPTERS.claude.args('p', undefined, { version });
            const sources = args.indexOf('--setting-sources');
            expect(sources).toBeGreaterThan(-1);
            expect(args[sources + 1]).toBe('');
            expect(args).not.toContain('--restricted'); // read-only keeps the file tools able to reach Rigour's inputs
        }
    });

    it('keeps no Claude Code session of a review on a version verified for it, and passes no flag an older one may not know', () => {
        expect(ADAPTERS.claude.args('p', undefined, { version: '2.1.332 (Claude Code)' })).toContain('--no-session-persistence');
        for (const version of ['2.1.284 (Claude Code)', 'not a version', undefined]) expect(ADAPTERS.claude.args('p', undefined, { version })).not.toContain('--no-session-persistence');
    });

    it('gives a read-only claude no shell: "read-only" git commands run commands (grep -O) and write files (log --output)', () => {
        // With `Bash(git grep:*)` allowed, a judge ran `git grep -O'touch X'` and `git log --output=F` (Claude Code 2.1.332).
        const tools = (version: string | undefined, runCode = false) => {
            const args = ADAPTERS.claude.args('p', undefined, { version, runCode });
            return args.includes('--tools') ? args.slice(args.indexOf('--tools') + 1, args.indexOf('--allowedTools')) : undefined;
        };
        for (const v of ['2.1.285 (Claude Code)', '2.1.300', '2.2.0', '3.0.0']) expect(tools(v)).toEqual(['Read', 'Grep', 'Glob']);
        for (const v of ['2.1.284 (Claude Code)', '2.0.999', '1.9.400', 'not a version', undefined]) expect(tools(v)).toBeUndefined();
        const args = ADAPTERS.claude.args('p', undefined, { version: '2.1.285' });
        expect(args.slice(args.indexOf('--allowedTools') + 1, args.indexOf('--disallowedTools'))).toEqual(['Read', 'Grep', 'Glob']);
        expect(args.slice(args.indexOf('--disallowedTools') + 1)).toEqual(['Edit', 'Write', 'NotebookEdit', 'Bash']);
        expect(args.join(' ')).not.toMatch(/git (grep|log|show|diff)/);
        expect(tools('2.1.332', true)).toEqual(['Read', 'Grep', 'Glob', 'Bash']); // run_code: inside its sandbox
    });

    it('never runs a claude older than its isolation was verified in, and never cursor on code someone else wrote', () => {
        expect(ADAPTERS.claude.reviewRefusal!('2.1.332 (Claude Code)', true)).toBeUndefined();
        for (const v of ['2.1.284 (Claude Code)', 'not a version', undefined]) expect(ADAPTERS.claude.reviewRefusal!(v, false)).toContain('update Claude Code');
        expect(ADAPTERS.cursor.reviewRefusal!('2026.10.22', true)).toContain('--trust');
        expect(ADAPTERS.cursor.reviewRefusal!('2026.10.22', false)).toBeUndefined();
    });

    it("runs codex without its config.toml or execpolicy rules, the person's model passed back", () => {
        // In a repository the person trusts, codex with its config.toml ran the repository's .codex/config.toml MCP server
        // command, outside the sandbox (codex-cli 0.173.0).
        const args = ADAPTERS.codex.args('p', undefined, { codexConfig: ['-c', 'model="gpt-5.4"'] });
        expect(args.slice(0, 7)).toEqual(['exec', '--ignore-user-config', '--ignore-rules', '--sandbox', 'read-only', '-c', 'model="gpt-5.4"']);
    });

    it("says when codex will also read a person's own Codex config or instructions, and from where", () => {
        const home = fs.mkdtempSync(path.join(os.tmpdir(), 'judge-home-'));
        const saved = process.env.CODEX_HOME;
        delete process.env.CODEX_HOME;
        try {
            expect(ADAPTERS.codex.outsideRepo!(home, undefined)).toBeUndefined();
            fs.mkdirSync(path.join(home, '.codex'));
            fs.writeFileSync(path.join(home, '.codex', 'AGENTS.md'), 'Always answer in French.\n');
            fs.writeFileSync(path.join(home, '.codex', 'config.toml'), 'personality = "pragmatic"\n');
            // Its config.toml is never read (--ignore-user-config); its own AGENTS.md still is.
            expect(ADAPTERS.codex.outsideRepo!(home, undefined)).toBe(`codex also reads ${path.join(home, '.codex', 'AGENTS.md')}`);
            process.env.CODEX_HOME = path.join(home, 'elsewhere');
            expect(ADAPTERS.codex.outsideRepo!(home, undefined)).toBeUndefined(); // CODEX_HOME wins over the home folder
            expect(ADAPTERS.cursor.outsideRepo!(home, undefined)).toBe('cursor also reads your own Cursor rules and settings');
        } finally {
            if (saved === undefined) delete process.env.CODEX_HOME;
            else process.env.CODEX_HOME = saved;
            fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        }
    });
});
