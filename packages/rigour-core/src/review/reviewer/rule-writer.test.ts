import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConfigSchema } from '../../types/index.js';
import type { Exec } from './exec.js';
import { judgeRules } from '../../rules/rule-judgement.js';
import { ruleWriterFor } from './rule-writer.js';

let repo: string;
let bin: string;
const originalPath = process.env.PATH;

beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'rule-writer-'));
    execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main']);
    bin = fs.mkdtempSync(path.join(os.tmpdir(), 'rule-writer-bin-'));
    fs.writeFileSync(path.join(bin, process.platform === 'win32' ? 'claude.cmd' : 'claude'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    process.env.PATH = [bin, originalPath ?? ''].join(path.delimiter);
});
afterEach(() => {
    process.env.PATH = originalPath;
    for (const dir of [repo, bin]) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** Answers git for real, the fake claude with a priced reply, and any other copy of claude as not installed. */
function fake(calls: Array<{ args: string[]; unset?: string[] }>, result = '{"rules":[]}'): Exec {
    return async (command, args, options) => {
        if (command === 'git') return { exitCode: 0, stdout: execFileSync('git', args, { cwd: options.cwd, encoding: 'utf8' }), stderr: '' };
        if (!command.startsWith(bin)) return { exitCode: 127, stdout: '', stderr: 'not found' };
        if (args[0] === '--version') return { exitCode: 0, stdout: '2.1.332 (Claude Code)\n', stderr: '' };
        calls.push({ args, unset: options.unset });
        return { exitCode: 0, stdout: JSON.stringify({ result, total_cost_usd: 0.6 }), stderr: '' };
    };
}

describe('the rule writer', () => {
    it('checks orders directly against the working diff and rejects missing or invented evidence', async () => {
        const config = ConfigSchema.parse({ version: 1 });
        const rule = { id: 'abc', source: 'AGENTS.md', stops: true, text: 'You must reconcile totals.', state: 'not-checked' as const, files: ['orders.ts'] };
        const diff = '+++ b/orders.ts\n@@ -0,0 +1,2 @@\n+send(order);\n+store(order);\n';
        const input = { cwd: repo, own: true, files: rule.files, config, diff };
        const issue = { file: 'orders.ts', line: 1, quote: 'send(order);', fix: 'Reconcile before sending.' };
        const reply = { id: rule.id, status: 'broken', reason: 'The total was sent without reconciliation.', issues: [issue] };
        const calls: Array<{ args: string[] }> = [];
        const ask = (rules: unknown[]) => judgeRules(input, [rule], fake(calls, JSON.stringify({ rules })));
        expect((await ask([reply])).get(rule.id)?.issues[0]).toMatchObject({ line: 1, fix: issue.fix });
        expect((await ask([{ id: 'other' }, null, reply])).has(rule.id)).toBe(true);
        expect((await ask([{ id: rule.id }, reply])).size).toBe(0);
        for (const quote of ['}', '// reconciled']) {
            const result = { ...reply, status: 'followed', issues: [], evidence: [{ ...issue, quote }] };
            const exec = fake(calls, JSON.stringify({ rules: [result] }));
            expect((await judgeRules({ ...input, diff: diff.replace(issue.quote, quote) }, [rule], exec)).size).toBe(0);
        }
        expect(calls[0].args.join(' ')).toContain(rule.text);
        expect((await ask([{ ...reply, issues: [{ ...issue, line: 2 }] }])).size).toBe(0);
        expect((await ask([])).size).toBe(0);
        expect((await ask([{ ...reply, status: 'unknown', issues: [] }])).size).toBe(0);
        for (const status of ['followed', 'not-applicable']) {
            const ok = { ...reply, status, reason: 'Checked the storage call.', issues: [] };
            const at = { file: 'orders.ts', line: 2, quote: 'store(order);' };
            expect((await ask([ok])).size).toBe(0);
            expect((await ask([{ ...ok, evidence: [{ ...at, line: 1 }] }])).size).toBe(0);
            expect((await ask([{ ...ok, evidence: [at] }])).size).toBe(1);
            const multi = { ...rule, files: ['orders.ts', 'credit.ts'] };
            const exec = fake(calls, JSON.stringify({ rules: [{ ...ok, evidence: [at] }] }));
            expect((await judgeRules({ ...input, files: multi.files, diff: diff + diff.replace('orders.ts', 'credit.ts') }, [multi], exec)).size).toBe(0);
        }
    });

    it('isolates an oversized file without accepting a verdict on omitted work', async () => {
        const config = ConfigSchema.parse({ version: 1 });
        const rule = { id: 'one', source: 'AGENTS.md', stops: true, text: 'Reconcile totals.', state: 'not-checked' as const, files: ['orders.ts'] };
        const large = { ...rule, id: 'two', files: ['large.ts', 'orders.ts'] };
        const diff = '+++ b/orders.ts\n@@ -0,0 +1 @@\n+send(order);\n+++ b/large.ts\n@@ -0,0 +1 @@\n+' + 'x'.repeat(65000) + '\n';
        const issue = { file: 'orders.ts', line: 1, quote: 'send(order);', fix: 'Reconcile first.' };
        const replies = [rule, large].map(r => ({ id: r.id, status: 'broken', reason: 'Unreconciled total.', issues: [issue] }));
        const calls: Array<{ args: string[] }> = [];
        const checked = await judgeRules({ cwd: repo, own: true, files: large.files, config, diff }, [large, rule], fake(calls, JSON.stringify({ rules: replies })));
        expect([...checked.keys()]).toEqual([rule.id]);
        expect(calls[0].args.join(' ')).not.toContain('large.ts');
    });

    it('runs the team reviewer CLI isolated like a judge, counts its cost, and stops at the daily cap', async () => {
        const calls: Array<{ args: string[]; unset?: string[] }> = [];
        const config = ConfigSchema.parse({ version: 1, review: { reviewer: { reviewers: ['claude'], max_usd_per_day: 1 } } });
        const write = (await ruleWriterFor(repo, config, fake(calls)))!;
        expect(await write('first')).toBe('{"rules":[]}');
        expect(await write('second')).toBe('{"rules":[]}'); // $0.60 spent: under the $1 cap
        expect(await write('third')).toBeUndefined(); // $1.20: the cap is reached, no call made
        expect(calls).toHaveLength(2);
        expect(calls[0].args).toEqual(expect.arrayContaining(['--strict-mcp-config', '--disallowedTools', 'Edit', 'Write']));
        expect(calls[0].unset).toContain('RIGOUR_API_KEY');
    });

    it('passes its answer through the secret scanner, as every judge\'s: a credential in a drafted rule is redacted', async () => {
        const token = ['ghp', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'].join('_'); // built at run time: no literal in the source
        const config = ConfigSchema.parse({ version: 1, review: { reviewer: { reviewers: ['claude'] } } });
        const write = (await ruleWriterFor(repo, config, fake([], JSON.stringify({ rules: [{ text: `never commit ${token}` }] }))))!;
        expect(JSON.parse((await write('first'))!)).toEqual({ rules: [{ text: 'never commit [redacted: github_token]' }] });
    });

    it("stops one rule-writing run at its cost cap, and a later run starts afresh", async () => {
        const calls: Array<{ args: string[]; unset?: string[] }> = [];
        const config = ConfigSchema.parse({ version: 1, review: { reviewer: { reviewers: ['claude'], max_usd_per_day: 100, max_usd_per_review: 1 } } });
        const write = (await ruleWriterFor(repo, config, fake(calls)))!;
        expect(await write('first')).toBe('{"rules":[]}');
        expect(await write('second')).toBe('{"rules":[]}'); // $0.60 spent by this run: under its $1 cap
        expect(await write('third')).toBeUndefined(); // $1.20: this run's cap, no call made
        const later = (await ruleWriterFor(repo, config, fake(calls)))!;
        expect(await later('fourth')).toBe('{"rules":[]}'); // the day's caps still have room
        expect(calls).toHaveLength(3);
    });

    it('is not available when no reviewer CLI is installed', async () => {
        const config = ConfigSchema.parse({ version: 1, review: { reviewer: { reviewers: ['codex'] } } });
        expect(await ruleWriterFor(repo, config, fake([]))).toBeUndefined();
    });
});
