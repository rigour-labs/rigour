/**
 * A team's written rules held through the real hooks on a small project: one rule broken, one kept and one overridden,
 * from the agent's finish to the push. No model runs.
 */
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { answerRule, buildBriefing, readiness, ConfigSchema, RULE_OVERRIDES, reviewChange, type ReviewResult } from '@rigour-labs/core';
import { dismissCommand } from './dismiss.js';
import { gitPushGateCommand } from './hooks-git.js';
import { hooksPushCommand } from './hooks-push.js';
import { hooksStopCommand } from './hooks-stop.js';
import { listRules, rulesSetCommand, setRule } from './rules.js';
import { notAPerson } from './rules-person.js';
import { loadStudioRules, overrideFromStudio, saveStudioRule } from './studio-rules.js';

const RULES = [
    '# Working here',
    '',
    '- Never use `console.log`: it is lost in production.',
    '- Every job in `src/jobs/` must take `withLock()` before its first read.',
    '- Do not call `setInterval()`; the scheduler owns repeating work.',
    '- Prefer small functions in `src/jobs/`.',
    '',
].join('\n');
const AGENTS = ['CLAUDECODE', 'CURSOR_AGENT', 'CODEX_SANDBOX', 'CODEX_SANDBOX_NETWORK_DISABLED', 'GEMINI_CLI', 'CLINE_ACTIVE'];

let root: string;
let repo: string;
const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
const write = (rel: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), body);
};
/** The agent finishes: what holds it, or an empty string when it may stop. */
async function finish(session = 's1'): Promise<string> {
    const out = await hooksStopCommand('claude', JSON.stringify({ cwd: repo, session_id: session }), '/');
    const reply = out ? JSON.parse(out) : {};
    return reply.decision === 'block' ? reply.reason : '';
}
const push = () => hooksPushCommand(JSON.stringify({ cwd: repo, tool_input: { command: 'git push' } }), '/');
const review = (): Promise<ReviewResult> => {
    git('add', '-A', '-N');
    return reviewChange({ cwd: repo, config: ConfigSchema.parse({ version: 1 }), source: { mode: 'base', base: 'main' } });
};
const idOf = (words: string) => listRules(repo).find(r => r.text.includes(words))!.id;
/** The key `rigour review` prints under the finding on `file`. */
function keyOn(file: string): string {
    const kept = (fs.readdirSync(path.join(root, 'home'), { recursive: true, encoding: 'utf8' }) as string[]).find(f => f.endsWith('rule-breaks.json'))!;
    return (JSON.parse(fs.readFileSync(path.join(root, 'home', kept), 'utf8')) as Array<{ key: string; file: string }>).findLast(b => b.file === file)!.key;
}
async function dismiss(key: string, reason: string): Promise<string> {
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await dismissCommand(repo, key, { reason });
    return said.mock.calls.flat().join('\n');
}

let exitCode: typeof process.exitCode;
beforeEach(() => {
    exitCode = process.exitCode;
    for (const name of AGENTS) vi.stubEnv(name, undefined); // this suite may itself run in an agent's shell
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'written-rules-'));
    vi.stubEnv('RIGOUR_HOME', path.join(root, 'home'));
    repo = path.join(root, 'repo');
    fs.mkdirSync(repo);
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'ana@team.dev');
    git('config', 'user.name', 'Ana');
    git('config', 'commit.gpgsign', 'false');
    write('rigour.yml', 'version: 1\n');
    write('.gitignore', '.rigour/*\n!.rigour/rule-overrides.json\n');
    write('AGENTS.md', RULES);
    git('add', '-A');
    git('commit', '-qm', 'init');
    git('switch', '-qc', 'feature');
});
afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    process.exitCode = exitCode;
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const SLOW = process.platform === 'win32' ? 120_000 : 45_000; // several whole reviews and git processes

describe('a team\'s written rules, from the finish to the push', () => {
    it('briefs both orders, sends all three lines back, and rechecks the fix before finishing', async () => {
        write('AGENTS.md', [
            '- You must not leave dead code: no unused functions and no branches that can never run.',
            '- You must never swallow an error: every catch block logs or rethrows.',
        ].join('\n'));
        git('add', 'AGENTS.md');
        git('commit', '-qm', 'rules');
        git('branch', '-f', 'main');
        const file = 'src/orders.ts';
        const rules = buildBriefing(repo, { files: [file], goal: 'Update orders' }).items.filter(i => i.requirement);
        expect(rules).toHaveLength(2);
        write(file, [
            'type Order = {total: number};', '',
            'function oldDiscount(total: number) {', '    return total * 0.1;', '}', '',
            'export function processOrder(order: Order) {',
            '    if (order.total < 0 && order.total > 0) {', '        return 0;', '    }', '',
            '    try {', '        return Number(order.total);', '', '', '',
            '    } catch {}', '    return 0;', '}',
        ].join('\n'));
        git('add', file);
        const broken = await review();
        expect(broken.status).toBe('FAIL');
        expect(broken.rules?.map(r => 'rule:' + r.id)).toEqual(rules.map(r => r.id));
        expect(broken.findings.map(f => f.line)).toEqual([3, 8, 17]);
        const message = await finish();
        for (const line of [3, 8, 17]) expect(message).toContain(file + ':' + line);
        expect(message).toContain('oldDiscount');
        expect(message).toContain('rethrow');
        write(file, 'export function processOrder(order: {total: number}) { return order.total; }\n');
        expect(await finish()).toBe('');
        const fixed = await review();
        expect(fixed.status).toBe('PASS');
        expect(readiness({ review: fixed, reviewerAsked: false }).technical.state).toBe('ready');
    }, SLOW);

    it('holds the agent on the broken rule, asks about the one it cannot read, and lets a person accept the third', async () => {
        write('src/api.ts', 'export function api(user: string) {\n  console.log(user);\n  return user;\n}\n');
        write('src/jobs/sync.ts', 'export async function sync(db: Db) {\n  await withLock(db);\n  return db.read();\n}\n');
        write('src/clock.ts', 'export function clock(tick: () => void) {\n  return setInterval(tick, 1000);\n}\n');
        git('add', '-A');
        git('commit', '-qm', 'work');

        const held = await finish();
        expect(held).toContain('src/api.ts:2');
        expect(held).toContain('src/clock.ts:2');
        expect(held).toContain(`[${idOf('withLock')}] AGENTS.md:4`);
        const blocked = await push();
        expect(blocked.exitCode).toBe(2);
        expect(blocked.message).toContain('src/api.ts:2');
        expect(blocked.message).toContain("your team's rule at AGENTS.md:4, which this change touches");

        // Broken: the agent fixes it. Kept: it answers, with the line that shows it.
        write('src/api.ts', 'export function api(user: string) {\n  return user;\n}\n');
        answerRule(repo, { rule: idOf('withLock'), verdict: 'kept', quote: 'await withLock(db);', note: 'the lock is taken before the read' });
        // The third is right here, and the agent cannot say so for a person.
        const key = keyOn('src/clock.ts');
        vi.stubEnv('CLAUDECODE', '1');
        expect(await dismiss(key, 'the scheduler is not up yet here')).toContain("this shell is Claude Code's");
        expect(() => overrideFromStudio(repo, key, 'the scheduler is not up yet here')).toThrow(/started by Claude Code/);
        const still = await finish();
        expect(still).toContain('src/clock.ts:2');
        expect(still).not.toContain('src/api.ts');
        expect(still).toContain('Not checked independently');

        vi.stubEnv('CLAUDECODE', undefined);
        overrideFromStudio(repo, key, 'the scheduler is not up yet here');
        expect(await finish()).toContain('Not checked independently');
        git('add', '-A');
        git('commit', '-qm', 'fix, and an accepted break');
        const goes = await push();
        expect(goes).toMatchObject({ exitCode: 2 });
        expect(goes.message).toContain('Not checked independently');

        const result = await review();
        expect(result.findings.filter(f => f.id === 'team-rule')).toEqual([]);
        expect(result.rules?.map(r => [r.line, r.state, r.said])).toEqual([
            [3, 'no-break-found', undefined],
            [4, 'agent-says-kept', 'the lock is taken before the read'],
            [5, 'overridden', 'ana@team.dev: the scheduler is not up yet here'],
        ]);
        expect(JSON.parse(git('show', `HEAD:${RULE_OVERRIDES.split(path.sep).join('/')}`)).entries).toMatchObject([{ key, file: 'src/clock.ts', by: 'ana@team.dev', reason: 'the scheduler is not up yet here' }]);
    }, SLOW);

    it('bounds retries but keeps an unanswered order blocking the push', async () => {
        write('src/jobs/sync.ts', 'export async function sync(db: Db) {\n  return db.read();\n}\n');
        git('add', '-A');
        git('commit', '-qm', 'job');
        for (const attempt of [1, 2, 3]) expect(await finish()).toContain(`attempt ${attempt} of 3`);
        const afterCap = await hooksStopCommand('claude', JSON.stringify({ cwd: repo, session_id: 's1' }), '/');
        expect(JSON.parse(afterCap).systemMessage).toContain('Team rules remain unresolved');
        const goes = await push();
        expect(goes.exitCode).toBe(2);
        expect(goes.message).toContain("your team's rule at AGENTS.md:4, which this change touches");
    }, SLOW);

    it('rechecks the final Cursor repair and starts fresh on a later mistake', async () => {
        const stop = (loop_count: number) => hooksStopCommand('cursor', JSON.stringify({ cwd: repo, conversation_id: 'cursor', loop_count }), '/');
        const clean = 'export const api = 1;\n';
        const broken = 'export const api = 1;\nconsole.log(api);\n';
        write('src/api.ts', clean);
        git('add', 'src/api.ts');
        expect(await stop(0)).toBe('');
        write('src/api.ts', broken);
        for (const count of [0, 1, 2]) expect(await stop(count)).toContain('src/api.ts:2');
        write('src/api.ts', clean);
        expect(await stop(3)).toBe('');
        write('src/api.ts', broken);
        expect(await stop(0)).toContain('attempt 1 of 3');
    }, SLOW);

    it('checks push switches on the command and leaves an unrelated source edit alone', async () => {
        write('AGENTS.md', '- Never push with `--no-verify`.\n');
        git('add', 'AGENTS.md');
        git('commit', '-qm', 'workflow');
        git('branch', '-f', 'main');
        write('src/job.ts', 'export const job = 1;\n');
        expect((await review()).status).toBe('PASS');
        const gate = (command: string) => hooksPushCommand(JSON.stringify({ cwd: repo, tool_input: { command } }), '/');
        expect(await gate('git push --no-verify origin HEAD')).toMatchObject({ exitCode: 2, message: expect.stringContaining('AGENTS.md:1') });
        expect((await gate('git push origin HEAD && echo --no-verify')).exitCode).toBe(0);
        write('AGENTS.md', '# Rules\n');
        expect((await gate('git push --no-verify origin HEAD')).exitCode).toBe(2);
    }, SLOW);

    it.each(['main', 'trunk'])('checks committed work against the remote tip on %s', async branch => {
        git('switch', '-q', 'main');
        if (branch !== 'main') git('branch', '-m', branch);
        const before = git('rev-parse', 'HEAD').trim();
        write('AGENTS.md', '# Rules\n');
        write('src/api.ts', 'export const api = 1;\nconsole.log(api);\n');
        git('add', '-A');
        git('commit', '-qm', 'change orders');
        const head = git('rev-parse', 'HEAD').trim();
        const ref = 'refs/heads/' + branch;
        const result = await gitPushGateCommand([ref, head, ref, before].join(' '), repo);
        expect(result.exitCode).toBe(1);
        expect(result.message).toContain('src/api.ts:2');
    }, SLOW);

    it('says at the push that a change takes one of the rules out', async () => {
        write('AGENTS.md', RULES.replace(/- Never use `console.log`.*\n/, ''));
        write('src/api.ts', 'export function api(user: string) {\n  console.log(user);\n  return user;\n}\n');
        git('add', '-A');
        git('commit', '-qm', 'less strict');
        const blocked = await push();
        expect(blocked.exitCode).toBe(2);
        expect(blocked.message).toContain('src/api.ts:2');
        expect(blocked.message).toContain("your team's rule at AGENTS.md:3, because this change takes it out or rewords it");
    }, SLOW);

    it('holds a push of a change the agent itself says breaks a rule', async () => {
        write('src/jobs/sync.ts', 'export async function sync(db: Db) {\n  return db.read();\n}\n');
        git('add', '-A');
        git('commit', '-qm', 'job');
        await review();
        answerRule(repo, { rule: idOf('withLock'), verdict: 'broken', quote: 'return db.read();', note: 'it reads before any lock' });
        const blocked = await push();
        expect(blocked.exitCode).toBe(2);
        expect(blocked.message).toContain('src/jobs/sync.ts:2');
    }, SLOW);
});

describe('what a rule does, set by a person', () => {
    it('writes the mode to rigour.yml from Studio, and the rule follows it', async () => {
        const id = idOf('console.log');
        write('src/api.ts', 'export function api(user: string) {\n  console.log(user);\n  return user;\n}\n');
        const saved = saveStudioRule(repo, { id, mode: 'warn' });
        expect(saved.diff).toContain('mode: warn');
        expect(saved.rules.find(r => r.id === id)).toMatchObject({ mode: 'warn', chosen: true });
        const result = await review();
        expect(result.findings.filter(f => f.id === 'team-rule')).toEqual([]);
        expect(result.advisory.filter(f => f.id === 'team-rule')).toHaveLength(1);
        setRule(repo, { id, mode: null });
        expect(loadStudioRules(repo).rules.find(r => r.id === id)).toMatchObject({ mode: 'stop', chosen: false });
        expect(() => saveStudioRule(repo, { id, mode: 'maybe' })).toThrow(/stop, warn, off/);
        expect(() => saveStudioRule(repo, { id: 'ffffffffff', mode: 'warn' })).toThrow(/no rule/);
    }, SLOW);

    it('refuses to loosen a rule for an agent, by the command or by the file, and lets it make one stricter', async () => {
        const id = idOf('console.log');
        write('src/api.ts', 'export function api(user: string) {\n  console.log(user);\n  return user;\n}\n');
        vi.stubEnv('CLAUDECODE', '1');
        const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        await rulesSetCommand(repo, id, 'off', {});
        expect(said.mock.calls.flat().join('\n')).toContain('a person\'s decision');
        expect(fs.readFileSync(path.join(repo, 'rigour.yml'), 'utf8')).toBe('version: 1\n');
        write('rigour.yml', `version: 1\nrules:\n  ${id}:\n    mode: off\n`);
        expect((await review()).findings.filter(f => f.id === 'team-rule')).toHaveLength(1);
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        await rulesSetCommand(repo, idOf('Prefer small'), 'stop', {});
        expect(listRules(repo).find(r => r.text.startsWith('Prefer small'))).toMatchObject({ mode: 'stop' });
    }, SLOW);

    it('takes a decision only at a terminal, in a shell no agent runs', () => {
        expect(notAPerson('Accepting a broken rule', { env: {}, tty: true })).toBeUndefined();
        expect(notAPerson('Accepting a broken rule', { env: {}, tty: false })).toContain('run it in a terminal');
        expect(notAPerson('Accepting a broken rule', { env: { CURSOR_AGENT: '1' }, tty: true })).toContain("Cursor's");
    });
});
