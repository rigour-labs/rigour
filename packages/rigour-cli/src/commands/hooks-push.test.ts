import { execFileSync, spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readThread } from '@rigour-labs/core';
import { hooksPushCommand, isPush, pushHookOutput, pushTarget } from './hooks-push.js';
import { setReportOnlyHere } from './report-only.js';

// The reviewer's daily cap, as the push gate asks it; each test says what today's spend leaves.
const cap = vi.hoisted(() => ({ reason: undefined as string | undefined }));
// A gate that crashed, as the review reports it: each test that needs one names it.
const crashed = vi.hoisted(() => ({ gates: [] as string[] }));
vi.mock('@rigour-labs/core', async (importOriginal) => {
    const core = await importOriginal<typeof import('@rigour-labs/core')>();
    return {
        ...core,
        reviewerCapReached: async () => cap.reason,
        reviewChange: async (...args: Parameters<typeof core.reviewChange>) => {
            const review = await core.reviewChange(...args);
            return crashed.gates.length ? { ...review, gateErrors: [...review.gateErrors, ...crashed.gates] } : review;
        },
    };
});
// Built at run time: no credential-shaped literal is kept in the repository.
const AWS_KEY = 'AKIA' + 'Q7XJ4P2M8K3L5N9R';

describe("where the push gate's message goes", () => {
    it('gives the agent a note on a push that goes ahead as context it sees, and a block on stderr', () => {
        const note = 'Rigour: the model review of abc1234ef was skipped: the daily run cap is reached.';
        expect(JSON.parse(pushHookOutput({ exitCode: 0, message: note }, false).stdout!)).toEqual({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: note } });
        expect(pushHookOutput({ exitCode: 2, message: 'blocked' }, false)).toEqual({ stderr: 'blocked' }); // Claude Code feeds exit 2's stderr back
        expect(pushHookOutput({ exitCode: 0, message: note }, true)).toEqual({ stderr: note }); // git's pre-push: the person at the terminal
        expect(pushHookOutput({ exitCode: 0, message: '' }, false)).toEqual({});
    });
});

describe('push command parsing', () => {
    it('acts on a real push only', () => {
        expect(isPush('git push -u origin feature')).toBe(true);
        expect(isPush('cd app && git -C . push')).toBe(true);
        expect(isPush('git push --dry-run')).toBe(false);
        expect(isPush('git status && npm test')).toBe(false);
        expect(isPush('echo "do not git pushx"')).toBe(false);
        expect(isPush('claude -p review --disallowedTools "Bash(git push:*)"')).toBe(false); // text inside an argument
        expect(isPush('npm test && git push origin main')).toBe(true);
        expect(isPush('git -C "/work/my app" push')).toBe(true);
    });

    it('finds the repository the push runs in', () => {
        expect(pushTarget('cd /work/app && git push')).toBe('/work/app');
        expect(pushTarget('git -C "/work/my app" push')).toBe('/work/my app');
        expect(pushTarget('git push')).toBeUndefined();
    });
});

describe('rigour hooks push', () => {
    let repo: string;
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
    const write = (rel: string, body: string) => {
        fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
        fs.writeFileSync(path.join(repo, rel), body);
    };
    const push = (command = 'git push') => hooksPushCommand(JSON.stringify({ cwd: repo, tool_input: { command } }), '/');

    beforeEach(() => {
        repo = fs.mkdtempSync(path.join(os.tmpdir(), 'push-gate-'));
        git('init', '-q', '-b', 'main');
        git('config', 'user.email', 't@example.com');
        git('config', 'user.name', 't');
        git('config', 'commit.gpgsign', 'false');
        write('.gitignore', '.rigour/\nnode_modules/\n');
        write('src/main.ts', "import { used } from './util';\nconsole.log(used);\n");
        write('src/util.ts', 'export const used = 1;\n');
        write('package.json', '{"scripts":{"start":"node src/main.ts"}}\n');
        write('rigour.yml', 'version: 1\ngates:\n  unused_exports:\n    block: true\n'); // this team blocks on dead code
        git('add', '-A');
        git('commit', '-qm', 'init');
        git('checkout', '-q', '-b', 'feature');
    });
    afterEach(() => { fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

    it('in report-only, lets a push through and says what would have stopped it, by the team\'s switch or the person\'s', async () => {
        write('src/util.ts', 'export const used = 1;\nexport const forgotten = 2;\n');
        git('commit', '-qam', 'adds an export nothing uses');
        expect((await push()).exitCode).toBe(2);
        setReportOnlyHere(repo, true); // the person's switch, in the git directory
        const reported = await push();
        expect(reported.exitCode).toBe(0);
        expect(reported.message).toContain('Rigour (report only: not blocked;');
        expect(reported.message).toContain('the push would have been blocked');
        expect(pushHookOutput(reported, true).stderr).toContain('would have been blocked'); // git's pre-push: the terminal
        expect(pushHookOutput(reported, false).stdout).toContain('would have been blocked'); // the agent: context it sees
        setReportOnlyHere(repo, false);
        write('rigour.yml', 'version: 1\ngates:\n  unused_exports:\n    block: true\nhooks:\n  report_only: true\n');
        expect((await push()).exitCode).toBe(2); // written into the file by anyone at all: not the team's yet
        git('checkout', '-q', 'main'); // carries the edited file along
        git('commit', '-qm', 'reports only', 'rigour.yml');
        git('checkout', '-q', 'feature');
        git('merge', '-q', '--no-edit', 'main'); // the team's switch, on the base
        const byTheTeam = await push();
        expect(byTheTeam.exitCode).toBe(0);
        expect(byTheTeam.message).toContain('the push would have been blocked');
    }, 120_000); // four pushes, each a whole gate run: a slow Windows runner has needed 62 s

    it("never lets a person's report-only lower a team that requires blocking", async () => {
        write('src/util.ts', 'export const used = 1;\nexport const forgotten = 2;\n');
        git('commit', '-qam', 'adds an export nothing uses');
        write('rigour.yml', 'version: 1\ngates:\n  unused_exports:\n    block: true\nhooks:\n  report_only: false\n'); // the team's floor
        setReportOnlyHere(repo, true);
        const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
        expect((await push()).exitCode).toBe(2);
        expect(stderr.mock.calls.map(call => String(call[0])).join('')).toContain("the team's rigour.yml requires blocking here");
        stderr.mockRestore();
    });

    it('blocks a push that leaves the scope its open pull request declares, and checks nothing without one', async () => {
        // A gh of our own on PATH: `pr view` answers with an open pull request, or fails.
        const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-gh-'));
        fs.writeFileSync(path.join(bin, 'gh.js'), "const reply = process.env.FAKE_GH;\nif (reply === 'fail') { console.error('no pull requests found'); process.exit(1); }\nconsole.log(JSON.stringify({ state: 'OPEN', body: reply === 'widened' ? '## Scope\\n- `src/`\\n- `docs/`\\n- `rigour.yml`' : '## Scope\\n- `src/`' }));\n");
        if (process.platform === 'win32') fs.writeFileSync(path.join(bin, 'gh.cmd'), `@"${process.execPath}" "%~dp0gh.js" %*\r\n`);
        else fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/gh.js" "$@"\n`, { mode: 0o755 });
        const saved = { PATH: process.env.PATH, FAKE_GH: process.env.FAKE_GH, GH_TOKEN: process.env.GH_TOKEN, RIGOUR_GITHUB_ACCOUNT: process.env.RIGOUR_GITHUB_ACCOUNT };
        process.env.PATH = [bin, process.env.PATH ?? ''].join(path.delimiter);
        delete process.env.GH_TOKEN; delete process.env.RIGOUR_GITHUB_ACCOUNT;
        try {
            write('rigour.yml', 'version: 1\nreview:\n  goal: on\n');
            write('docs/notes.md', '# notes\n');
            git('add', '-A');
            git('commit', '-qm', 'notes');
            process.env.FAKE_GH = 'fail';
            expect((await push()).exitCode).toBe(0); // gh failing: no goal to check, never a crash
            write('docs/notes.md', '# notes, again\n');
            git('commit', '-qam', 'notes again'); // a new HEAD: the description is read again
            process.env.FAKE_GH = 'open';
            const blocked = await push();
            expect(blocked.exitCode).toBe(2);
            expect(blocked.message).toContain('Changes docs/notes.md, outside the scope the description declares');
            expect(blocked.message).toContain('Changes rigour.yml, outside the scope'); // the branch changed it too
            expect(readThread(repo)!.events.filter(e => e.kind === 'goal').map(e => [e.moment, e.declared, e.blocks])).toEqual([['push', true, 2]]);
            // The author does what the block says: adds the paths to the description's Scope. No new commit is needed.
            process.env.FAKE_GH = 'widened';
            expect((await push()).exitCode).toBe(0);
        } finally {
            for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
            fs.rmSync(bin, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        }
    });

    it('tells the agent a reached cap skipped the model review, and starts nothing', async () => {
        write('rigour.yml', 'version: 1\nreview:\n  reviewer:\n    enabled: true\n    max_usd_per_day: 1\n');
        git('commit', '-qam', 'reviewer on');
        cap.reason = 'the daily cost cap is reached: $1.20 of $1.00 reported today in this repository (review.reviewer.max_usd_per_day)';
        try {
            const result = await push();
            expect(result.exitCode).toBe(0); // a skipped review never blocks the push
            expect(result.message).toMatch(/^Rigour: the model review of [0-9a-f]{9} was skipped: the daily cost cap is reached: \$1\.20 of \$1\.00 .*\(review\.reviewer\.max_usd_per_day\)\.$/);
            expect(result.message).not.toContain('runs in the background');
        } finally {
            cap.reason = undefined;
        }
    });

    it('lets any other command, and a clean branch, through', async () => {
        expect(await push('npm test')).toEqual({ exitCode: 0, message: '' });
        // As an agent runs it: a command that is not a push says nothing and exits 0, as the shell filter it replaced did.
        const cli = path.resolve(__dirname, '../../dist/cli.js');
        const ran = spawnSync(process.execPath, [cli, 'hooks', 'push', '--stdin'], { input: JSON.stringify({ cwd: repo, tool_input: { command: 'npm test' } }), encoding: 'utf8' });
        expect(ran).toMatchObject({ status: 0, stdout: '', stderr: '' });
        write('src/util.ts', 'export const used = 2;\n');
        git('commit', '-qam', 'tweak');
        expect(await push()).toEqual({ exitCode: 0, message: '' });
    });

    it('says a check that could not run, and lets the push through: a TypeScript project whose program cannot be built', async () => {
        write('tsconfig.json', '{"extends":"./.generated/tsconfig.json"}\n');
        write('src/util.ts', 'export const used = 2;\n');
        git('add', '-A');
        git('commit', '-qm', 'typed change, broken config');
        const result = await push();
        expect(result.exitCode).toBe(0);
        expect(result.message).toMatch(/could not run, so (it|they) did not check this push \(not blocking\)/);
        expect(result.message).toContain('- typed-checks-unavailable could not run: ');
        expect(result.message).toContain('.generated/tsconfig.json');
        expect(readThread(repo, 'feature')?.events.map(e => [e.kind, e.passed, e.failed])).toEqual([['push', true, 0]]);
    });

    it('lets a push through when a gate crashed, but fails closed when the credential check could not run', async () => {
        write('src/util.ts', 'export const used = 2;\n');
        git('commit', '-qam', 'tweak');
        crashed.gates = ['ast'];
        try {
            const other = await push();
            expect(other.exitCode).toBe(0);
            expect(other.message).toContain('- ast could not run');
            crashed.gates = ['security-patterns'];
            const credentials = await push();
            expect(credentials.exitCode).toBe(2);
            expect(credentials.message).toContain('- security-patterns could not run, so this push was not checked for credentials');
            setReportOnlyHere(repo, true); // fails closed in report-only too
            expect((await push()).exitCode).toBe(2);
        } finally {
            crashed.gates = [];
        }
    }, 60_000); // several pushes, each a whole gate run

    it("says the dependencies are not installed, by the project's own package manager, and never blocks a clean change for it", async () => {
        write('package.json', JSON.stringify({ scripts: { typecheck: 'tsc --noEmit' }, devDependencies: { typescript: '^5', eslint: '^9' } }));
        write('pnpm-lock.yaml', 'lockfileVersion: 9.0\n');
        write('src/util.ts', 'export const used = 2;\n');
        git('add', '-A');
        git('commit', '-qm', 'tweak, nothing installed');
        const result = await push();
        expect(result.exitCode).toBe(0);
        expect(result.message).toContain("the project's dependencies are not installed (no node_modules); run `pnpm install`");
        expect(result.message.match(/dependencies are not installed/g)).toHaveLength(1); // one line for every tool it stopped
        // The count is the checks named, not the lines: one line here can name several tools.
        const named = result.message.split('\n').filter(line => line.startsWith('- ')).flatMap(line => line.includes(': the project') ? line.slice(2, line.indexOf(': the project')).split(', ') : [line]);
        expect(named.length).toBeGreaterThan(1);
        expect(result.message).toContain(`Rigour: ${named.length} check${named.length === 1 ? '' : 's'} could not run`);
        expect(result.message).not.toMatch(/\bnpm\b/);
    });

    it('in report-only, still refuses a push that adds a real credential, and reports the rest', async () => {
        setReportOnlyHere(repo, true);
        write('src/util.ts', `export const used = 1;\nexport const forgotten = 2;\nexport const awsKeyId = '${AWS_KEY}';\n`);
        git('commit', '-qam', 'adds a key');
        const result = await push();
        expect(result.exitCode).toBe(2);
        expect(result.message).toContain('Push blocked: this push adds a credential, which report-only still refuses');
        expect(result.message).toContain('src/util.ts:3');
        // What was blocked (the credential) and what was not (the rest) are said apart, never "nothing was blocked".
        expect(result.message).not.toContain('nothing was blocked');
        expect(result.message).toContain('Not blocked (report only; `rigour setup --block` makes them block): 2 other check(s) failed that would have blocked this push:');
        expect(result.message.split('Not blocked (report only')[0]).not.toContain('Unused export');
        // Removing the key in a new commit is not enough: the commit that added it is still pushed.
        write('src/util.ts', 'export const used = 1;\nexport const forgotten = 2;\n');
        git('commit', '-qam', 'key removed');
        const history = await push();
        expect(history.exitCode).toBe(2);
        expect(history.message).toMatch(/commit [0-9a-f]{7} \("adds a key"\) adds a credential: src\/util\.ts:3/);
        expect(history.message).toContain('git rebase -i');
        // Out of history (the two commits squashed into one without the key), report-only lets the rest through.
        git('reset', '-q', '--soft', 'main');
        git('commit', '-qm', 'forgotten, no key');
        expect((await push()).exitCode).toBe(0);
    }, 60_000); // several pushes, each a whole gate run

    it('refuses a push whose later commit removes a key an earlier commit added, and names that commit (block mode)', async () => {
        write('src/k.ts', `export const k = '${AWS_KEY}';\n`);
        git('add', '-A');
        git('commit', '-qm', 'add k');
        const added = git('rev-parse', '--short=7', 'HEAD').trim();
        fs.rmSync(path.join(repo, 'src/k.ts'));
        git('add', '-A');
        git('commit', '-qm', 'remove k');
        const result = await push();
        expect(result.exitCode).toBe(2);
        expect(result.message).toContain(`- [CRITICAL] commit ${added} ("add k") adds a credential: src/k.ts:1`);
        expect(result.message).toContain(`git rebase -i ${added}~1`);
        expect(result.message).toContain('Rotate the key');
    }, 60_000);

    it('keeps the gates\' logging out of the verdict: a log in the git directory, named only when the push fails', async () => {
        const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
        const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        try {
            write('src/util.ts', 'export const used = 2;\n');
            git('commit', '-qam', 'tweak');
            const clean = await push();
            expect(clean).toEqual({ exitCode: 0, message: '' });
            expect([...stderr.mock.calls, ...errors.mock.calls].map(call => String(call[0])).join('')).not.toMatch(/info: .*Scanning/);
            const log = path.join(repo, '.git', 'rigour', 'push-gates.log');
            expect(fs.readFileSync(log, 'utf8')).toContain('Scanning'); // the logging is kept, out of the output
            write('src/util.ts', 'export const used = 1;\nexport const forgotten = 2;\n');
            git('commit', '-qam', 'add forgotten');
            const failed = await push();
            // The printed path is the real one (macOS's /var is /private/var; Windows may shorten a folder name).
            const printed = failed.message.match(/\(full output: (.+?push-gates\.log)\)/)?.[1];
            expect(printed && fs.realpathSync.native(printed)).toBe(fs.realpathSync.native(log));
            expect(fs.readdirSync(os.tmpdir()).filter(name => name.startsWith('rigour-push-') && fs.statSync(path.join(os.tmpdir(), name)).mtimeMs > Date.now() - 60_000)).toEqual([]);
        } finally {
            stderr.mockRestore();
            errors.mockRestore();
        }
    }, 60_000);

    it('blocks a push that adds an export nothing uses, saying where', async () => {
        write('src/util.ts', 'export const used = 1;\nexport const forgotten = 2;\n');
        git('commit', '-qam', 'add forgotten');
        const result = await push();
        expect(result.exitCode).toBe(2);
        expect(result.message).toContain('Push blocked');
        expect(result.message).toContain('src/util.ts:2 Unused export');
    });

    it("blocks a push the project's own formatter rejects, and keeps the output in a log", async () => {
        const bin = path.join(repo, 'node_modules', '.bin');
        fs.mkdirSync(bin, { recursive: true });
        fs.writeFileSync(path.join(bin, 'prettier.js'), "console.log('[warn] src/util.ts'); process.exit(1);\n");
        fs.writeFileSync(path.join(bin, 'prettier'), '#!/bin/sh\nexec node "$(dirname "$0")/prettier.js" "$@"\n', { mode: 0o755 });
        fs.writeFileSync(path.join(bin, 'prettier.cmd'), '@node "%~dp0\\prettier.js" %*\r\n');
        write('src/util.ts', 'export const used =   3;\n');
        git('commit', '-qam', 'unformatted');
        const result = await push();
        expect(result.exitCode).toBe(2);
        expect(result.message).toContain('- format failed: prettier --check');
        const log = result.message.match(/full output: (\S+)\)/)![1];
        expect(fs.readFileSync(log, 'utf8')).toContain('[warn] src/util.ts');
    });
});
