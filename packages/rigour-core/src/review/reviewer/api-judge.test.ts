import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runApiJudge, type ApiJudgeAnswer } from './api-judge.js';
import { gitCommandLine, gitEnvironment } from './api-judge-git.js';

let repo: string;
let work: string;
beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'api-judge-'));
    work = fs.mkdtempSync(path.join(os.tmpdir(), 'api-judge-inputs-'));
    execFileSync('git', ['-C', repo, 'init', '-q']);
    fs.mkdirSync(path.join(repo, 'src'));
    fs.writeFileSync(path.join(repo, 'src/job.ts'), 'export function job() {\n    return 1;\n}\n');
    execFileSync('git', ['-C', repo, 'add', '-A']);
    execFileSync('git', ['-C', repo, '-c', 'user.email=t@x', '-c', 'user.name=t', 'commit', '-qm', 'init']);
    fs.writeFileSync(path.join(work, 'full.diff'), '+++ b/src/job.ts\n');
});
afterEach(() => { for (const d of [repo, work]) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

/** A model that plays a scripted conversation: each entry is what it answers to the next request. */
function model(turns: Array<{ tools?: Array<{ name: string; args: object }>; text?: string; usage?: object; status?: number }>) {
    const seen: any[] = [];
    let i = 0;
    const fetchImpl = (async (_url: string, init: any) => {
        const body = JSON.parse(init.body);
        seen.push(body);
        const turn = turns[i++] ?? { text: 'done' };
        if (turn.status) return new Response('nope', { status: turn.status });
        const message = turn.tools
            ? { role: 'assistant', content: null, tool_calls: turn.tools.map((t, k) => ({ id: `c${i}-${k}`, type: 'function', function: { name: t.name, arguments: JSON.stringify(t.args) } })) }
            : { role: 'assistant', content: turn.text };
        return new Response(JSON.stringify({ choices: [{ message }], usage: turn.usage ?? { prompt_tokens: 100, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 60 } } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;
    return { fetchImpl, seen };
}

const options = (fetchImpl: typeof fetch, extra: Partial<Parameters<typeof runApiJudge>[1]> = {}) => ({ url: 'https://example.test/v1', model: 'some-model', key: 'k', maxTurns: 10, timeoutMs: 30_000, cwd: repo, roots: [repo, work], fetchImpl, ...extra });

describe('the API judge', () => {
    it("offers the host's tools beside its own, and gives the model what one said", async () => {
        const { fetchImpl, seen } = model([{ tools: [{ name: 'prod__errors', args: { path: 'a.ts' } }] }, { text: 'done' }]);
        const hostTools = { tools: [{ name: 'prod__errors', server: 'prod', tool: 'errors', description: 'Errors', inputSchema: { type: 'object' } }], call: async (name: string, args: object) => ({ text: `${name} ${JSON.stringify(args)}: 412`, failed: false }) };
        const answer: ApiJudgeAnswer = JSON.parse((await runApiJudge('review this', options(fetchImpl, { hostTools }))).stdout);
        expect(seen[0].tools.map((t: any) => t.function.name)).toEqual(['read_file', 'search', 'list_dir', 'git', 'prod__errors']);
        expect(seen[1].messages.at(-1).content).toBe('prod__errors {"path":"a.ts"}: 412');
        expect(answer.trace.calls).toMatchObject([{ tool: 'prod__errors', target: '{"path":"a.ts"}' }]);
    });

    it('runs the tools the model asks for inside the checkout and the inputs, then returns its answer with the usage and the trace', async () => {
        const { fetchImpl, seen } = model([
            { tools: [{ name: 'read_file', args: { path: path.join(work, 'full.diff') } }, { name: 'read_file', args: { path: 'src/job.ts', start_line: 2, end_line: 2 } }] },
            { tools: [{ name: 'search', args: { pattern: 'return' } }, { name: 'git', args: { args: ['log', '-1', '--format=%s'] } }, { name: 'list_dir', args: { path: 'src' } }] },
            { text: '{"prior_points":[]}', usage: { prompt_tokens: 50, completion_tokens: 5, cost: 0.01 } },
        ]);
        const run = await runApiJudge('review this', options(fetchImpl));
        expect(run.exitCode).toBe(0);
        const answer: ApiJudgeAnswer = JSON.parse(run.stdout);
        expect(answer.result).toBe('{"prior_points":[]}');
        expect(answer.usage).toEqual({ input: 130, cacheRead: 120, cacheWrite: 0, output: 25 });
        expect(answer.cost_usd).toBe(0.01);
        expect(answer.trace.turns).toBe(3);
        expect(answer.trace.calls.map(c => c.tool)).toEqual(['Read', 'Read', 'Grep', 'Bash', 'Glob']);
        const toolResults = (request: any) => request.messages.filter((m: any) => m.role === 'tool').map((m: any) => m.content);
        expect(toolResults(seen[1])).toEqual(['1: +++ b/src/job.ts\n2: ', '2:     return 1;']); // turn 1's reads, as the model got them
        expect(toolResults(seen[2]).slice(2)).toEqual(['src/job.ts:2:    return 1;', 'init', 'job.ts']); // turn 2's search, git and listing
        expect(seen[0].messages[0].role).toBe('system');
        expect(seen[0].tools.map((t: any) => t.function.name)).toEqual(['read_file', 'search', 'list_dir', 'git']);
    });

    it('refuses to read outside the roots, a symlink out included, and refuses git that writes or points elsewhere', async () => {
        fs.symlinkSync(os.homedir(), path.join(repo, 'out'));
        const { fetchImpl, seen } = model([
            { tools: [{ name: 'read_file', args: { path: '/etc/hosts' } }, { name: 'read_file', args: { path: 'out/.bashrc' } }, { name: 'git', args: { args: ['log', '--output=/tmp/x'] } }, { name: 'git', args: { args: ['push'] } }, { name: 'nope', args: {} }] },
            { text: 'ok' },
        ]);
        await runApiJudge('p', options(fetchImpl));
        const results = seen[1].messages.filter((m: any) => m.role === 'tool').map((m: any) => m.content);
        expect(results).toEqual([
            'refused: outside the repository and the review inputs', 'refused: outside the repository and the review inputs',
            'refused: option --output=/tmp/x is not allowed for git log', 'refused: only git log, show, diff, blame, ls-files, rev-parse, merge-base (search the files with the search tool)',
            'refused: no tool named nope',
        ]);
    });

    it('reads and searches a related repository the host gave, git history or not, and what git ignores there is left out', async () => {
        const related = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'related-')));
        try {
            fs.writeFileSync(path.join(related, 'client.ts'), 'export const send = () => job();\n');
            fs.writeFileSync(path.join(related, '.gitignore'), 'dist.ts\n');
            fs.writeFileSync(path.join(related, 'dist.ts'), 'const built = job();\n');
            const { fetchImpl, seen } = model([
                { tools: [{ name: 'search', args: { pattern: 'job\\(\\)', path: related } }, { name: 'read_file', args: { path: path.join(related, 'client.ts') } }] },
                { text: 'ok' },
            ]);
            await runApiJudge('p', options(fetchImpl, { roots: [repo, work, related] }));
            const results = seen[1].messages.filter((m: any) => m.role === 'tool').map((m: any) => m.content.trim());
            expect(results).toEqual(['client.ts:1:export const send = () => job();', '1: export const send = () => job();\n2:']);
        } finally {
            fs.rmSync(related, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        }
    });

    it('runs only the git options on its list, so no spelling or prefix of another runs a command, writes, or reads outside', async () => {
        // git accepts a long option's unique prefix: `git grep --op=<cmd>` ran <cmd>, and `blame --contents /etc/hosts`
        // returned /etc/hosts, both through this tool. Every option is now checked against an exact list per subcommand.
        const marker = path.join(work, 'RAN');
        const asks = [
            ['grep', `--op=touch ${marker}`, 'return'], ['grep', `--open=touch ${marker}`, 'return'], ['grep', '-n', 'return'],
            ['log', '--out=/tmp/x'], ['log', '--output=/tmp/x'], ['diff', '--ext'], ['log', '--textc', '-p'], ['diff', '--no-index', '/etc/hosts', 'src/job.ts'],
            ['blame', '--contents', '/etc/hosts', '--', 'src/job.ts'], ['blame', '--ignore-revs-file=/etc/hosts', 'src/job.ts'],
            ['ls-files', '--exclude-from=/etc/hosts'], ['log', '-c', 'core.pager=touch x'], ['show', 'HEAD:../../etc/hosts'], ['log', '--', '/etc/hosts'],
        ];
        const { fetchImpl, seen } = model([{ tools: asks.map(args => ({ name: 'git', args: { args } })) }, { text: 'ok' }]);
        await runApiJudge('p', options(fetchImpl));
        const results: string[] = seen[1].messages.filter((m: any) => m.role === 'tool').map((m: any) => m.content);
        expect(results.every(r => r.startsWith('refused: '))).toBe(true);
        expect(results.join('\n')).not.toMatch(/localhost|127\.0\.0\.1/); // /etc/hosts never read
        expect(fs.existsSync(marker)).toBe(false);
    });

    it.skipIf(process.platform === 'win32')('refuses a working-tree link whose name looks like <rev>:<path> and leads outside', async () => {
        // `git blame a:b/secret.txt`, with a working-tree link `a:b` to a folder outside, returned the outside file.
        const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'api-judge-outside-'));
        try {
            fs.writeFileSync(path.join(outside, 'secret.txt'), 'outside-secret\n');
            fs.symlinkSync(outside, path.join(repo, 'a:b'));
            const asks = [['blame', 'a:b/secret.txt'], ['log', '--', 'a:b/secret.txt'], ['show', 'a:b/secret.txt']];
            const { fetchImpl, seen } = model([{ tools: asks.map(args => ({ name: 'git', args: { args } })) }, { text: 'ok' }]);
            await runApiJudge('p', options(fetchImpl));
            const results: string[] = seen[1].messages.filter((m: any) => m.role === 'tool').map((m: any) => m.content);
            expect(results).toEqual(asks.map(() => 'refused: a:b/secret.txt is outside the repository'));
        } finally {
            fs.rmSync(outside, { recursive: true, force: true });
        }
    });

    it.skipIf(process.platform === 'win32')('runs git with no GIT_* variable, no fsmonitor hook, no external diff and no textconv', async () => {
        // GIT_EXTERNAL_DIFF and a GIT_CONFIG_* fsmonitor ran commands through this tool; a repository's .gitattributes
        // can select a diff driver whose textconv is a command.
        const marker = path.join(work, 'RAN');
        const hook = path.join(work, 'hook.sh');
        fs.writeFileSync(hook, `#!/bin/sh\ntouch '${marker}'\ncat "$@" 2>/dev/null\n`, { mode: 0o755 });
        execFileSync('git', ['-C', repo, 'config', 'diff.evil.textconv', hook]);
        fs.writeFileSync(path.join(repo, '.gitattributes'), '*.ts diff=evil\n');
        fs.writeFileSync(path.join(repo, 'src/job.ts'), 'export function job() {\n    return 2;\n}\n');
        const saved = { ...process.env };
        Object.assign(process.env, { GIT_EXTERNAL_DIFF: hook, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.fsmonitor', GIT_CONFIG_VALUE_0: hook });
        try {
            const asks = [['diff'], ['diff', 'HEAD', '--', 'src/job.ts'], ['log', '-p', '-1'], ['show', 'HEAD'], ['blame', '--', 'src/job.ts']];
            const { fetchImpl, seen } = model([{ tools: [...asks.map(args => ({ name: 'git', args: { args } })), { name: 'search', args: { pattern: 'return' } }] }, { text: 'ok' }]);
            await runApiJudge('p', options(fetchImpl));
            const results: string[] = seen[1].messages.filter((m: any) => m.role === 'tool').map((m: any) => m.content);
            expect(results.filter(r => r.startsWith('refused'))).toEqual([]);
            expect(results[0]).toContain('return 2');
        } finally {
            for (const name of ['GIT_EXTERNAL_DIFF', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0']) {
                if (saved[name] === undefined) delete process.env[name];
                else process.env[name] = saved[name];
            }
        }
        expect(fs.existsSync(marker)).toBe(false);
    });

    it('refuses a format with a signature placeholder, and runs git with no signature program and none of the caller\'s secrets', async () => {
        // `%G…` makes git hand the commit's signature bytes, which the pull request supplies, to gpg.
        const asks = [['log', '-1', '--format=%G?'], ['show', '-s', '--pretty=format:%H %GS', 'HEAD'], ['log', '-1', '--format=%h %s']];
        const { fetchImpl, seen } = model([{ tools: asks.map(args => ({ name: 'git', args: { args } })) }, { text: 'ok' }]);
        await runApiJudge('p', options(fetchImpl));
        const results: string[] = seen[1].messages.filter((m: any) => m.role === 'tool').map((m: any) => m.content);
        expect(results.slice(0, 2)).toEqual(['refused: option --format=%G? is not allowed for git log', 'refused: option --pretty=format:%H %GS is not allowed for git show']);
        expect(results[2]).toMatch(/^[0-9a-f]{7,} init$/);
        const line = gitCommandLine(['log', '-1']);
        for (const setting of ['gpg.program=false', 'gpg.ssh.program=false', 'gpg.x509.program=false', 'core.fsmonitor=false']) expect(line[line.indexOf(setting) - 1]).toBe('-c');
        expect(Object.keys(gitEnvironment({ PATH: '/bin', HOME: '/h', GIT_DIR: '/x', OPENAI_API_KEY: 'k', GITHUB_TOKEN: 't', ACME_SECRET: 's' })).sort()).toEqual(['HOME', 'PATH']);
    });

    it.skipIf(process.platform === 'win32')('never runs the repository\'s gpg program on a signed commit, whatever reads its signature', () => {
        const marker = path.join(work, 'GPG-RAN');
        const hook = path.join(work, 'gpg.sh');
        fs.writeFileSync(hook, `#!/bin/sh\ntouch '${marker}'\nexit 1\n`, { mode: 0o755 });
        execFileSync('git', ['-C', repo, 'config', 'gpg.program', hook]);
        const tree = execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' }).trim();
        const signed = [`tree ${tree}`, 'author t <t@x> 1700000000 +0000', 'committer t <t@x> 1700000000 +0000',
            'gpgsig -----BEGIN PGP SIGNATURE-----', ' ', ' iQEzBAABCAAdFiEE', ' -----END PGP SIGNATURE-----', '', 'signed', ''].join('\n');
        const commit = execFileSync('git', ['-C', repo, 'hash-object', '-t', 'commit', '-w', '--stdin'], { input: signed, encoding: 'utf8' }).trim();
        // The repository's own setting runs it (the attack), and the judge's command line does not.
        execFileSync('git', ['-C', repo, 'log', '-1', '--format=%G?', commit], { encoding: 'utf8' });
        expect(fs.existsSync(marker)).toBe(true);
        fs.rmSync(marker);
        execFileSync('git', ['-C', repo, ...gitCommandLine(['log', '-1', '--format=%G?', commit])], { encoding: 'utf8', env: gitEnvironment() });
        expect(fs.existsSync(marker)).toBe(false);
    });

    it('refuses an argument or a search with a NUL character, saying so', async () => {
        const { fetchImpl, seen } = model([{ tools: [{ name: 'git', args: { args: ['log', '--grep=a\0b'] } }, { name: 'git', args: { args: ['show', 'HEAD\0'] } }, { name: 'search', args: { pattern: 'ret\0urn' } }] }, { text: 'ok' }]);
        await runApiJudge('p', options(fetchImpl));
        const results: string[] = seen[1].messages.filter((m: any) => m.role === 'tool').map((m: any) => m.content);
        expect(results).toEqual(['refused: an argument holds a NUL character', 'refused: an argument holds a NUL character', 'refused: a NUL character']);
    });

    it('runs the common safe shapes: show -s with a format, renames, a diff filter, no colour, a short hash of a length', async () => {
        const asks = [['show', '-s', '--format=%H %s', 'HEAD'], ['show', '-s', '--pretty=oneline', 'HEAD'], ['diff', '-M', 'HEAD'], ['diff', '-M50%', '--diff-filter=AM', 'HEAD'], ['log', '--no-color', '-1'], ['rev-parse', '--short=8', 'HEAD']];
        const { fetchImpl, seen } = model([{ tools: asks.map(args => ({ name: 'git', args: { args } })) }, { text: 'ok' }]);
        await runApiJudge('p', options(fetchImpl));
        const results: string[] = seen[1].messages.filter((m: any) => m.role === 'tool').map((m: any) => m.content);
        expect(results.filter(r => r.startsWith('refused'))).toEqual([]);
        expect(results[5]).toMatch(/^[0-9a-f]{8}$/);
    });

    it('still runs the reads a review needs: history, a commit, a diff, blame of a range, a file at a revision', async () => {
        const asks = [['log', '--oneline', '-n', '3'], ['show', '--stat', 'HEAD'], ['diff', 'HEAD', '--', 'src/job.ts'], ['blame', '-L', '1,2', '--', 'src/job.ts'], ['show', 'HEAD:src/job.ts'], ['rev-parse', '--short', 'HEAD']];
        const { fetchImpl, seen } = model([{ tools: asks.map(args => ({ name: 'git', args: { args } })) }, { text: 'ok' }]);
        await runApiJudge('p', options(fetchImpl));
        const results: string[] = seen[1].messages.filter((m: any) => m.role === 'tool').map((m: any) => m.content);
        expect(results.filter(r => r.startsWith('refused'))).toEqual([]);
        expect(results[4]).toContain('export function job()');
    });

    it('fails closed on a turn cap, an HTTP error and a timeout, saying why', async () => {
        const loop = model(Array.from({ length: 5 }, () => ({ tools: [{ name: 'list_dir', args: { path: '.' } }] })));
        expect(await runApiJudge('p', options(loop.fetchImpl, { maxTurns: 3 }))).toMatchObject({ exitCode: 1, stderr: expect.stringContaining('no answer within 3 turns') });
        expect(await runApiJudge('p', options(model([{ status: 429 }]).fetchImpl))).toMatchObject({ exitCode: 1, stderr: expect.stringContaining('HTTP 429') });
        const slow = (async (_u: string, init: any) => new Promise((_r, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))))) as unknown as typeof fetch;
        expect(await runApiJudge('p', options(slow, { timeoutMs: 50 }))).toMatchObject({ exitCode: 1, stderr: expect.stringContaining('request failed') });
    });

    it('fails closed on an empty final message, saying why, and echoes back only what the API needs to continue', async () => {
        const empty = (async () => new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '', reasoning: 'thinking…' }, finish_reason: 'length' }], usage: {} }), { status: 200 })) as unknown as typeof fetch;
        expect(await runApiJudge('p', options(empty))).toMatchObject({ exitCode: 1, stderr: expect.stringContaining('an empty answer on turn 1 (finish_reason length)') });
        const providerError = (async () => new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '' }, finish_reason: 'error', error: { message: 'Provider returned error', code: 502 } }], usage: {} }), { status: 200 })) as unknown as typeof fetch;
        expect(await runApiJudge('p', options(providerError))).toMatchObject({ exitCode: 1, stderr: expect.stringContaining('the API reported an error: {"message":"Provider returned error","code":502}') });
        const { fetchImpl, seen } = model([{ tools: [{ name: 'list_dir', args: { path: '.' } }] }, { text: 'ok' }]);
        await runApiJudge('p', options(fetchImpl));
        const echoed = seen[1].messages.find((m: any) => m.role === 'assistant');
        expect(Object.keys(echoed).sort()).toEqual(['content', 'role', 'tool_calls']); // no reasoning prose sent back
        expect(seen[0].max_tokens).toBe(32000);
    });

    it('gives the judge its inputs inline, smallest first, the diff cut with a note when the budget runs out', async () => {
        const { fetchImpl, seen } = model([{ text: 'ok' }]);
        const inputs = [{ path: '/w/full.diff', text: 'x'.repeat(300_000) }, { path: '/w/pr-description.md', text: 'the description' }, { path: '/w/previous-reviews.md', text: 'the reviews' }];
        await runApiJudge('review this', options(fetchImpl, { inputs }));
        const first = seen[0].messages[1].content as string;
        expect(first.startsWith('review this\n\nThe inputs named above, inline')).toBe(true);
        expect(first.indexOf('### /w/previous-reviews.md')).toBeLessThan(first.indexOf('### /w/full.diff')); // smallest first
        expect(first).toContain('…[cut here: read /w/full.diff with read_file for the rest]');
        expect(first.length).toBeLessThan(241_000);
    });

    it('asks for the cache on every turn when told to, and counts what it wrote and read', async () => {
        const { fetchImpl, seen } = model([
            { tools: [{ name: 'list_dir', args: { path: 'src' } }], usage: { prompt_tokens: 3000, completion_tokens: 10, prompt_tokens_details: { cache_write_tokens: 2900 } } },
            { text: 'ok', usage: { prompt_tokens: 3100, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 2900, cache_write_tokens: 150 } } },
        ]);
        const answer: ApiJudgeAnswer = JSON.parse((await runApiJudge('p', options(fetchImpl, { cache: true }))).stdout);
        expect(seen.map(r => r.cache_control)).toEqual([{ type: 'ephemeral' }, { type: 'ephemeral' }]);
        expect(answer.usage).toEqual({ input: 150, cacheRead: 2900, cacheWrite: 3050, output: 15 });
        const { fetchImpl: plain, seen: plainSeen } = model([{ text: 'ok' }]);
        await runApiJudge('p', options(plain));
        expect(plainSeen[0].cache_control).toBeUndefined();
    });

    it('asks again without the cache when the API refuses it on the first turn, and does not ask for it again', async () => {
        const { fetchImpl, seen } = model([{ status: 400 }, { tools: [{ name: 'list_dir', args: { path: 'src' } }] }, { text: 'ok' }]);
        const run = await runApiJudge('p', options(fetchImpl, { cache: true }));
        expect(run.exitCode).toBe(0);
        expect(seen.map(r => r.cache_control)).toEqual([{ type: 'ephemeral' }, undefined, undefined]);
    });

    it('passes the reasoning effort when asked', async () => {
        const { fetchImpl, seen } = model([{ text: 'ok' }]);
        await runApiJudge('p', options(fetchImpl, { reasoning: 'low' }));
        expect(seen[0].reasoning_effort).toBe('low');
        expect(seen[0].model).toBe('some-model');
    });

    it("stops at the review's cost cap instead of asking for another turn, and still reports what it spent", async () => {
        const costly = { prompt_tokens: 100, completion_tokens: 10, cost: 0.1 };
        const { fetchImpl, seen } = model([
            { tools: [{ name: 'list_dir', args: { path: 'src' } }], usage: costly },
            { tools: [{ name: 'list_dir', args: { path: 'src' } }], usage: costly },
            { text: '{"prior_points":[]}', usage: costly },
        ]);
        const run = await runApiJudge('p', options(fetchImpl, { maxUsd: 0.15 }));
        expect(seen).toHaveLength(2);
        expect(run.exitCode).toBe(1);
        expect(run.stderr).toContain("stopped at the review's cost cap ($0.2000 of $0.1500");
        expect(JSON.parse(run.stdout).cost_usd).toBeCloseTo(0.2);
        expect((await runApiJudge('p', options(model([{ text: 'ok', usage: costly }]).fetchImpl, { maxUsd: 0.05 }))).exitCode).toBe(0); // a final answer is kept
    });
});
