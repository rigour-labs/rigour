import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findingKey } from '../review/quiet.js';
import type { Config } from '../types/index.js';
import { answerRule } from './rule-answers.js';
import { countedOverrides, overrideRule, reportedBreak, RULE_OVERRIDES } from './rule-overrides.js';
import { checkRules, droppedRules, editBreaks, type RuleCheck } from './rule-check.js';
import { readAllRepoRules } from '../review-learning/repo-rules.js';
import { rememberMode } from './rule-settings.js';
import { agentRunning } from './person-state.js';

const RULES = [
    '# Rules',
    '',
    '- Never use `console.log`: it is lost in production.',
    '- Every job in `src/jobs/` must take `withLock()` before its first read.',
    '- Every feature must have a test.',
    '- Prefer small functions in `src/jobs/`.',
    '',
].join('\n');
const config = { gates: { team_rules: { enabled: true, ask_agent: true } } } as unknown as Config;

let root: string;
let repo: string;
let home: string | undefined;
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t.dev', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' });
const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
};
/** The branch's change against main, as a review reads it. */
function check(more: { trustedRef?: string; own?: boolean; config?: Config } = {}): RuleCheck {
    git('add', '-A', '-N');
    const diff = git('diff', '--no-ext-diff', 'main');
    const files = git('diff', '--name-only', 'main').split('\n').filter(Boolean);
    return checkRules({ cwd: repo, config: more.config ?? config, diff, files, own: more.own ?? true, ...(more.trustedRef ? { trustedRef: more.trustedRef } : {}) });
}
const states = (result: RuleCheck) => result.rules.map(r => [r.text.split(' ').slice(0, 3).join(' '), r.state]);
const lockRule = (result: RuleCheck) => result.rules.find(r => r.text.includes('withLock'))!;

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'rule-check-'));
    repo = path.join(root, 'repo');
    fs.mkdirSync(repo);
    home = process.env.RIGOUR_HOME;
    process.env.RIGOUR_HOME = path.join(root, 'home');
    git('init', '-q', '-b', 'main');
    write('AGENTS.md', RULES);
    write('src/a.ts', 'export const a = 1;\nconsole.log(a);\n');
    git('add', '-A');
    git('commit', '-qm', 'base');
    git('checkout', '-qb', 'work');
});
afterEach(() => {
    if (home === undefined) delete process.env.RIGOUR_HOME;
    else process.env.RIGOUR_HOME = home;
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('checkRules', () => {
    it('checks local functions by binding and avoids treating an equal boundary or a getter as impossible', () => {
        write('AGENTS.md', '- Never leave dead code.\n- Never swallow errors.\n');
        write('src/b.ts', [
            'const old = () => 1;',
            'function used() { return 42; }',
            'export const callback = used;',
            'const obj = { get total() { return Math.random(); } };',
            'if (obj.total < 0 && obj.total > 0) used();',
            'export function atZero(n: number) { if (n >= 0 && n <= 0) return used(); }',
            'try { used(); } catch (error) { throw error; }',
            'const example = "catch {}";',
        ].join('\n'));
        expect(check().failures.map(f => f.line)).toEqual([1]);
        write('src/b.ts', 'export const callback = () => 1;\ntry { callback(); } catch (err) { handle(err); }\n');
        expect(check().rules.map(r => r.state)).toEqual(['no-break-found', 'not-checked']);
    });

    it('blocks on a rule an added line breaks by its words, with the line', () => {
        write('src/b.ts', 'export function b() {\n  console.log("x");\n}\n');
        const { failures, rules } = check();
        expect(failures).toHaveLength(1);
        expect(failures[0]).toMatchObject({ id: 'team-rule', certainty: 'proven', files: ['src/b.ts'], line: 2 });
        expect(failures[0].details).toContain('console.log("x");');
        expect(rules).toMatchObject([{ state: 'broken', at: 'src/b.ts:2', stops: true, source: 'AGENTS.md' }]);
    });

    it('leaves alone what the base already had, and a line that only moved', () => {
        write('src/a.ts', 'export const a = 2;\nconsole.log(a);\n');
        expect(states(check())).toEqual([['Never use `console.log`:', 'no-break-found']]);
        write('src/a.ts', 'export const a = 1;\n');
        write('src/moved.ts', 'console.log(a);\n');
        expect(check().failures).toEqual([]);
    });

    it('names a line that moved to where the rule holds, from where it did not', () => {
        write('old/a.ts', 'export const a = 1;\nexport const b = 2;\nconsole.log(1);\n');
        write('new/AGENTS.md', '- Never use `console.log`.\n');
        write('AGENTS.md', '- Be kind.\n');
        git('add', '-A');
        git('commit', '-qm', 'two folders');
        git('branch', '-f', 'main');
        write('old/a.ts', 'export const a = 1;\nexport const b = 2;\n');
        write('new/b.ts', 'console.log(1);\n');
        expect(check().failures.map(f => f.files)).toEqual([['new/b.ts']]);
    });

    it('never reports a rule nothing settled as kept: it is not checked, or it is not placed', () => {
        write('src/jobs/sync.ts', 'export async function sync(db: Db) {\n  return db.read();\n}\n');
        const result = check();
        expect(states(result)).toEqual([['Never use `console.log`:', 'no-break-found'], ['Every job in', 'not-checked']]);
        expect(result.unplaced).toBe(1); // "Every feature must have a test." names nothing
        expect(result.failures).toEqual([]);
    });

    it('keeps a required call open even if the entire call is missing', () => {
        write('AGENTS.md', '- You must call `validateOrder()` before sending orders.\n- Always use `safeSend()` instead of `sendRaw()`.\n');
        write('src/b.ts', 'export const submit = () => send(order);\n');
        expect(check().rules.map(r => r.state)).toEqual(['not-checked', 'not-checked']);
    });

    it('does not certify a catch that discards the caught error', () => {
        write('AGENTS.md', '- You must never swallow an error: every catch block logs or rethrows.\n');
        for (const statement of ['throw new Error("failed");', 'console.log("ignored");']) {
            write('src/b.ts', 'try { run(); } catch (err) { ' + statement + ' }\n');
            expect(check().rules[0].state).toBe('not-checked');
        }
    });

    it('places a rule for a whole folder on every file in it, and counts one that only mentions the folder', () => {
        write('AGENTS.md', '- Every file in `src/` must call `register()` at the end.\n- Build output from `src/` must go through `bundleAssets()`.\n');
        write('src/b.ts', 'export const b = 2;\n');
        const result = check();
        expect(result.rules.map(r => [r.line, r.state])).toEqual([[1, 'not-checked']]);
        expect(result.unplaced).toBe(1);
    });

    it('takes the agent\'s answer as the agent\'s, with a quote from the change, until the file changes', () => {
        write('src/jobs/sync.ts', 'export async function sync(db: Db) {\n  await withLock(db);\n  return db.read();\n}\n');
        const { id } = lockRule(check());
        expect(() => answerRule(repo, { rule: id, verdict: 'kept', quote: 'await takeLock(db);', note: 'the lock is taken first' })).toThrow(/on no line/);
        expect(() => answerRule(repo, { rule: id, verdict: 'kept', note: 'the lock is taken first' })).toThrow(/Quote the line/);
        expect(() => answerRule(repo, { rule: id, verdict: 'kept', quote: 'await withLock(db);', note: 'ok' })).toThrow(/what you checked/);
        expect(() => answerRule(repo, { rule: 'ffffffffff', verdict: 'kept', quote: 'await withLock(db);', note: 'the lock is taken first' })).toThrow(/No question is open/);
        answerRule(repo, { rule: id, verdict: 'kept', quote: 'await  withLock(db);', note: 'the lock is taken before the read' });
        expect(lockRule(check())).toMatchObject({ state: 'agent-says-kept', at: 'src/jobs/sync.ts:2', said: 'the lock is taken before the read' });
        // Its word counts on the machine that asked it, never in a review of someone else's change.
        expect(lockRule(check({ own: false }))).toMatchObject({ state: 'not-checked' });
        write('src/jobs/sync.ts', 'export async function sync(db: Db) {\n  const rows = db.read();\n  await withLock(db);\n  return rows;\n}\n');
        expect(lockRule(check())).toMatchObject({ state: 'not-checked' });
    });

    it('blocks when the agent says its change breaks the rule', () => {
        write('src/jobs/sync.ts', 'export async function sync(db: Db) {\n  return db.read();\n}\n');
        const { id } = lockRule(check());
        answerRule(repo, { rule: id, verdict: 'broken', quote: 'return db.read();', note: 'it reads without the lock' });
        const result = check();
        expect(result.failures).toMatchObject([{ id: 'team-rule', certainty: 'proven', files: ['src/jobs/sync.ts'], line: 2 }]);
        expect(lockRule(result)).toMatchObject({ state: 'broken' });
    });

    it('is off with gates.team_rules.enabled: false', () => {
        write('src/b.ts', 'console.log("x");\n');
        const off = { gates: { team_rules: { enabled: false, ask_agent: true } } } as unknown as Config;
        expect(check({ config: off })).toEqual({ failures: [], rules: [], unplaced: 0 });
    });
});

describe('a person\'s override', () => {
    it('accepts one line with a reason, and holds again when the line changes', () => {
        write('src/b.ts', 'export function b() {\n  console.log("x");\n}\n');
        const key = keyOf(check());
        expect(reportedBreak(repo, key)).toMatchObject({ file: 'src/b.ts', code: 'console.log("x");' });
        expect(() => overrideRule(repo, key, 'no', 'ana@team.dev')).toThrow(/reason/);
        overrideRule(repo, key, 'the CLI prints here', 'ana@team.dev');
        const accepted = check();
        expect(accepted.failures).toEqual([]);
        expect(accepted.rules[0]).toMatchObject({ state: 'overridden', said: 'ana@team.dev: the CLI prints here' });
        expect(JSON.parse(fs.readFileSync(path.join(repo, RULE_OVERRIDES), 'utf8')).entries).toMatchObject([{ key, by: 'ana@team.dev', code: 'console.log("x");' }]);
        write('src/b.ts', 'export function b() {\n  console.log("y");\n}\n');
        expect(check().failures).toHaveLength(1);
    });

    it('does nothing when an agent writes the entry itself', () => {
        write('src/b.ts', 'console.log("x");\n');
        const key = keyOf(check());
        write(RULE_OVERRIDES, JSON.stringify({ version: 1, entries: [{ ...reportedBreak(repo, key), reason: 'a person agreed', by: 'ana@team.dev', at: '2026-01-01' }] }));
        expect(countedOverrides(repo).size).toBe(0);
        expect(check().failures).toHaveLength(1);
        // Once it is on the base, a person merged it.
        git('checkout', '-q', 'main');
        git('add', '-f', RULE_OVERRIDES);
        git('commit', '-qm', 'accepted');
        git('checkout', '-q', '-b', 'later');
        expect(countedOverrides(repo).size).toBe(1);
    });

    it('is read from the base alone in a review that trusts only the base', () => {
        write('src/b.ts', 'console.log("x");\n');
        overrideRule(repo, keyOf(check()), 'the CLI prints here', 'ana@team.dev');
        expect(check().failures).toEqual([]);
        expect(check({ trustedRef: 'main', own: false }).failures).toHaveLength(1);
    });
});

describe('a rule\'s mode', () => {
    const idOf = (words: string) => {
        write('src/jobs/x.ts', 'console.log("x");\n');
        const all = check({ config });
        const found = all.rules.find(r => r.text.includes(words))!.id;
        fs.rmSync(path.join(repo, 'src/jobs/x.ts'));
        return found;
    };

    it('ignores a rule loosened in rigour.yml until a person did it or it is on the base', () => {
        const id = idOf('console.log');
        write('src/b.ts', 'console.log("x");\n');
        write('rigour.yml', `rules:\n  ${id}:\n    mode: off\n`);
        expect(check().failures).toMatchObject([{ certainty: 'proven' }]);
        rememberMode(repo, id, 'off');
        expect(check().failures).toEqual([]);
    });

    it('warns without blocking when a person set it to, and keeps a rule that stops when its line is taken out', () => {
        const id = idOf('console.log');
        write('src/b.ts', 'console.log("x");\n');
        write('rigour.yml', `rules:\n  ${id}:\n    mode: warn\n`);
        rememberMode(repo, id, 'warn');
        expect(check().failures).toMatchObject([{ advisory: true, certainty: 'likely' }]);
        write('rigour.yml', `rules:\n  ${id}:\n    mode: stop\n`);
        rememberMode(repo, id, 'stop');
        fs.rmSync(path.join(repo, 'rigour.yml'));
        expect(check().failures).toMatchObject([{ certainty: 'proven' }]);
    });

    it('keeps the stricter mode the base has when the change takes the line out, until a person puts the rule back', () => {
        const { id } = readAllRepoRules(repo).find(r => r.text.startsWith('Prefer small'))!;
        git('checkout', '-q', 'main');
        write('rigour.yml', `rules:\n  ${id}:\n    mode: stop\n`);
        git('add', '-A');
        git('commit', '-qm', 'stop on it');
        git('checkout', '-q', '-B', 'work');
        fs.rmSync(path.join(repo, 'rigour.yml'));
        const mode = () => readAllRepoRules(repo).find(r => r.id === id)!.mode;
        expect(mode()).toBe('stop');
        rememberMode(repo, id, null);
        expect(mode()).toBe('warn');
    });

    it('asks about a rule that names nothing once a person sets it to stop', () => {
        write('src/b.ts', 'export const b = 2;\n');
        const { id } = readAllRepoRules(repo).find(r => r.text.startsWith('Every feature'))!;
        write('rigour.yml', `rules:\n  ${id}:\n    mode: stop\n`);
        const result = check();
        expect(result.unplaced).toBe(0);
        expect(result.rules.find(r => r.id === id)).toMatchObject({ state: 'not-checked', files: ['src/b.ts'] });
    });
});

describe('droppedRules', () => {
    it('names a must rule the change took out or reworded, and nothing when the rule files are as they were', () => {
        write('src/b.ts', 'console.log("x");\n');
        expect(droppedRules(repo, git('diff', 'main'))).toEqual([]);
        write('AGENTS.md', RULES.replace(/- Never use `console.log`.*\n/, ''));
        expect(check().failures).toEqual([]); // the checkout no longer has the rule
        expect(droppedRules(repo, git('diff', 'main'))).toMatchObject([{ source: 'AGENTS.md', line: 3, text: 'Never use `console.log`: it is lost in production.' }]);
        // A review that trusts only the base holds the change to it all the same.
        expect(check({ trustedRef: 'main', own: false }).failures).toHaveLength(1);
    });
});

describe('editBreaks', () => {
    it('finds a break on the lines an edit added', () => {
        const before = 'const a = 1;\nconsole.log(a);\n';
        expect(editBreaks(repo, config, 'src/a.ts', before, before)).toEqual([]);
        expect(editBreaks(repo, config, 'src/a.ts', before, `${before}console.log("new");\n`)).toMatchObject([{ stops: true, line: 3 }]);
        expect(editBreaks(repo, config, 'README.md', '', 'console.log("new");\n')).toEqual([]);
    });
});

describe('agentRunning', () => {
    it('knows an agent\'s shell, and leaves an editor\'s terminal to the person', () => {
        expect(agentRunning({ CLAUDECODE: '1' })).toBe('Claude Code');
        // An editor extension sets CLAUDECODE in the person's own terminal too; a tool call's shell alone is a child session.
        expect(agentRunning({ CLAUDECODE: '1' }, true)).toBeUndefined();
        expect(agentRunning({ CLAUDECODE: '1', CLAUDE_CODE_CHILD_SESSION: '1' }, true)).toBe('Claude Code');
        expect(agentRunning({ CURSOR_AGENT: '1' })).toBe('Cursor');
        expect(agentRunning({ CODEX_SANDBOX: 'seatbelt' })).toBe('Codex');
        expect(agentRunning({ CODEX_THREAD_ID: 't', CODEX_CI: '1' }, true)).toBe('Codex'); // outside its sandbox
        expect(agentRunning({ CURSOR_TRACE_ID: 'x', TERM_PROGRAM: 'vscode' })).toBeUndefined();
    });
});

/** The key of the one break a check found, as a review prints it. */
const keyOf = (result: RuleCheck): string => findingKey(result.failures[0]);

describe('an approved replacement with an explicit argument', () => {
    it.each([
        ['roundCents(dollars * 100)', 'broken'],
        ['Math.round(dollars * 100)', 'broken'],
        ['roundCents(dollars)', 'no-break-found'],
        ['dollars * 100', 'not-checked'],
        ['roundCents(dollars) * 100', 'not-checked'],
    ])('checks %s as %s', (expr, state) => {
        write('AGENTS.md', '- Never use `Math.round`. Use `roundCents(dollars)` to convert dollars to cents.\n');
        write('src/a.ts', "import { roundCents } from './money';\n\nexport function invoiceCents(dollars: number) {\n  return " + expr + ";\n}\n");
        const result = check();
        expect(result.rules).toMatchObject([{ state }]);
        if (state === 'broken') expect(result.failures).toMatchObject([{ line: 4, hint: expect.stringContaining('roundCents(dollars)') }]);
    });
});
