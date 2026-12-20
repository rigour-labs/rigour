import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SemanticBugsGate } from './semantic-bugs.js';
import { findingKey, mustFix, quietSplit } from '../review/quiet.js';
import { GateRunner } from './runner.js';
import { ConfigSchema } from '../types/index.js';

const LEAKY = [
    'export async function notify(endpoint: string, signature: string) {',
    "  return fetch(endpoint, { method: 'POST', headers: { 'x-hook-signature': signature } });",
    '}',
].join('\n');

describe('SemanticBugsGate', () => {
    let cwd: string;
    beforeEach(() => { cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'semantic-gate-')); });
    afterEach(() => { fs.rmSync(cwd, { recursive: true, force: true }); });

    function write(rel: string, body: string) {
        fs.mkdirSync(path.dirname(path.join(cwd, rel)), { recursive: true });
        fs.writeFileSync(path.join(cwd, rel), body);
    }

    it('runs an unvalidated candidate rule only when it is named', async () => {
        write('src/scroll.ts', "export function setup(fn: () => void) {\n  window.addEventListener('a', fn);\n  addEventListener('b', fn);\n}\n");
        expect(await new SemanticBugsGate().run({ cwd })).toEqual([]);
        const named = await new SemanticBugsGate({ rules: ['env/bare-browser-global'] }).run({ cwd });
        expect(named.map(f => [f.category, f.line])).toEqual([['env/bare-browser-global', 3]]);
    });

    it('reports a proven finding with its evidence, rule and verified metadata', async () => {
        write('src/notify.ts', LEAKY);
        const [failure, ...rest] = await new SemanticBugsGate().run({ cwd });
        expect(rest).toHaveLength(0);
        expect(failure).toMatchObject({
            id: 'semantic-bugs', files: ['src/notify.ts'], line: 2, severity: 'high',
            provenance: 'security', source: 'ast', category: 'credential-redirect', verified: true, confidence: 1,
        });
        expect(failure.title).toMatch(/^\[credential-redirect\]/);
        expect(failure.details).toContain('at src/notify.ts:2');
        // Keyed on the rule, the function and the code, never the line; dismissals recorded on its details still match.
        expect(failure.keyDetails).toContain('credential-redirect\u0000notify\u0000');
        expect(failure.legacyKeyDetails).toBeUndefined();
        expect(mustFix(failure)).toBe(true);
    });

    it('skips test files and declaration files', async () => {
        write('src/notify.test.ts', LEAKY);
        write('src/__tests__/notify.ts', LEAKY);
        write('types/notify.d.ts', 'export declare function notify(): void;\n');
        expect(await new SemanticBugsGate().run({ cwd })).toEqual([]);
    });

    it('honours a scoped run', async () => {
        write('src/notify.ts', LEAKY);
        write('src/other.ts', LEAKY);
        const failures = await new SemanticBugsGate().run({ cwd, patterns: ['src/other.ts'] });
        expect(failures.map(f => f.files?.[0])).toEqual(['src/other.ts']);
    });

    it('runs only the configured rules', async () => {
        write('src/notify.ts', LEAKY);
        expect(await new SemanticBugsGate({ rules: ['in-memory-aggregation'] }).run({ cwd })).toEqual([]);
    });

    it('runs learned rules from .rigour/rules next to the built-in ones', async () => {
        write('src/load.ts', "export const load = (url: string) => fetch(url, { method: 'GET' });\n");
        write('.rigour/rules/require-option-redirect-abcd1234.json', JSON.stringify({
            id: 'require-option-redirect-abcd1234', version: 1,
            pattern: { template: 'require-option', callee: { level: 'name', key: 'fetch' }, argIndex: 1, property: 'redirect' },
            message: 'fetch(...) does not set `redirect`.', severity: 'medium',
            source: { commit: 'abcdef0123', file: 'src/http.ts', function: 'post' },
            validation: { firesBefore: 1, firesAfter: 0, maxHits: 3, repoHits: [] },
        }));
        const [failure, ...rest] = await new SemanticBugsGate().run({ cwd });
        expect(rest).toHaveLength(0);
        expect(failure).toMatchObject({ files: ['src/load.ts'], line: 1, category: 'learned-rule', severity: 'medium' });
        expect(failure.title).toContain('[learned/require-option-redirect-abcd1234]');
        expect(failure.hint).toContain('fix abcdef01 in src/http.ts (post)');
    });

    function learnedRule(extra: Record<string, unknown> = {}) {
        write('.rigour/rules/require-option-redirect-abcd1234.json', JSON.stringify({
            id: 'require-option-redirect-abcd1234', version: 1,
            pattern: { template: 'require-option', callee: { level: 'name', key: 'fetch' }, argIndex: 1, property: 'redirect' },
            message: "fetch() is missing `redirect` (e.g. 'manual'); a fix in src/http.ts added it to the same call.", severity: 'medium',
            source: { commit: 'abcdef0123', file: 'src/http.ts', function: 'post' },
            validation: { firesBefore: 1, firesAfter: 0, maxHits: 3, repoHits: [] },
            ...extra,
        }));
    }

    it('makes a learned finding advice by default: shown, never blocking a review, the stop hook or a push', async () => {
        write('src/load.ts', "export const load = (url: string) => fetch(url, { method: 'GET' });\n");
        learnedRule();
        const [failure] = await new SemanticBugsGate().run({ cwd });
        expect(failure).toMatchObject({ certainty: 'likely', verified: false, confidence: 0.6 });
        expect(failure.title).toBe("[learned/require-option-redirect-abcd1234] fetch() is missing `redirect` (e.g. 'manual')");
        expect(mustFix(failure)).toBe(false);
        expect(quietSplit(cwd, [failure])).toMatchObject({ speaking: [], advisory: [failure] });
    });

    it('blocks with a learned finding once its rule is saved as blocking (rigour learn --block)', async () => {
        write('src/load.ts', "export const load = (url: string) => fetch(url, { method: 'GET' });\n");
        learnedRule({ blocking: true });
        const [failure] = await new SemanticBugsGate().run({ cwd });
        expect(failure).toMatchObject({ certainty: 'proven', verified: true, confidence: 1 });
        expect(mustFix(failure)).toBe(true);
        expect(quietSplit(cwd, [failure]).speaking).toEqual([failure]);
    });

    it('titles a finding with its first sentence, whole, cut at a word only past 160 characters', async () => {
        write('src/load.ts', "export const load = (url: string) => fetch(url, { method: 'GET' });\n");
        const title = async (message: string) => {
            learnedRule({ message });
            const [failure] = await new SemanticBugsGate().run({ cwd });
            return failure.title.replace('[learned/require-option-redirect-abcd1234] ', '');
        };
        expect(await title('fetch() is missing `redirect`. Apply the fix.')).toBe('fetch() is missing `redirect`');
        expect(await title('The value in `a.b` (from x. y) reaches fetch')).toBe('The value in `a.b` (from x. y) reaches fetch');
        expect(await title(`${'w'.repeat(150)} done. Next.`)).toBe(`${'w'.repeat(150)} done`);
        const cut = await title(`${'word '.repeat(40)}end. Second sentence.`);
        expect(cut.length).toBeLessThanOrEqual(160);
        expect(cut.endsWith('word…')).toBe(true);
    });

    it('keeps a learned finding dismissed when lines above it move', async () => {
        const body = "export function load(url: string) {\n  return fetch(url, { method: 'GET' });\n}\n";
        write('src/load.ts', body);
        learnedRule();
        const [before] = await new SemanticBugsGate().run({ cwd });
        write('src/load.ts', `import './setup';\n\n${body}`);
        const [after] = await new SemanticBugsGate().run({ cwd });
        expect(after.line).toBe((before.line ?? 0) + 2);
        expect(findingKey(after)).toBe(findingKey(before));
    });

    it('is on by default and can be turned off in rigour.yml', async () => {
        write('src/notify.ts', LEAKY);
        const on = await new GateRunner(ConfigSchema.parse({ version: 1 })).run(cwd);
        expect(on.failures.some(f => f.id === 'semantic-bugs')).toBe(true);
        const off = await new GateRunner(ConfigSchema.parse({ version: 1, gates: { semantic_bugs: { enabled: false } } })).run(cwd);
        expect(off.failures.some(f => f.id === 'semantic-bugs')).toBe(false);
    });
});

