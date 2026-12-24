/**
 * Twenty ordinary rounds of work under an approved plan, each done as asked: none may meet a stop, a question or a
 * held finish. Written before anything was tuned to them.
 */
import { spawnSync } from 'child_process';
import { describe, expect, it } from 'vitest';
import { listBehaviours, openQuestions, planInForce, planRecord } from '@rigour-labs/core';
import { planAtStop } from './plan-finish.js';
import { PROVES, Session } from './test-helpers.test-support.js';

const LONG = 120_000;
const pytest = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-m', 'pytest', '--version']).status === 0;

const test = (from: string, names: string, body: string) => `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { ${names} } from '${from}';\n${body}\n`;

const CART = `export interface Item { price: number; count: number }

export function total(items: Item[]): number {
    let sum = 0;
    for (const item of items) sum += item.price * item.count;
    return sum;
}

export function describe(items: Item[]): string {
    if (items.length === 0) return 'Empty';
    return \`\${items.length} items\`;
}
`;
const ROUTES = `import { total } from './cart.ts';

export const routes: Record<string, (body: any) => unknown> = {
    '/total': body => ({ total: total(body.items) }),
};
`;
const TS = {
    'package.json': '{\n  "name": "shop",\n  "type": "module",\n  "dependencies": { "zod": "^3.22.0" }\n}\n',
    'pnpm-lock.yaml': 'lockfileVersion: 9\n',
    'README.md': '# Shop\n\nA small shop.\n',
    'docs/API.md': '# API\n\n- /total\n',
    'src/index.ts': "export * from './cart.ts';\n",
    'src/cart.ts': CART,
    'src/cart.test.ts': test('./cart.ts', 'total', "test('adds up', () => assert.equal(total([{ price: 2, count: 3 }]), 6));"),
    'src/routes.ts': ROUTES,
    'src/util/money.ts': "export function money(cents: number): string {\n    return `€${(cents / 100).toFixed(2)}`;\n}\n",
    'locales/en.json': '{\n  "cart.empty": "Your cart is empty"\n}\n',
    'locales/de.json': '{\n  "cart.empty": "Ihr Warenkorb ist leer"\n}\n',
    'src/styles/cart.css': '.cart { color: red; }\n',
    '.github/workflows/ci.yml': 'on: push\n',
};
const JOB = 'def pending(jobs):\n    return [job for job in jobs if not job["done"]]\n\n\ndef name(job):\n    return job["name"].strip()\n';
const PY = {
    'pyproject.toml': '[project]\nname = "jobs"\nversion = "1.0"\n',
    'jobs/__init__.py': 'from .queue import pending\n',
    'jobs/queue.py': JOB,
    'tests/test_queue.py': 'from jobs.queue import name, pending\n\n\ndef test_pending():\n    assert pending([{"done": True}, {"done": False}]) == [{"done": False}]\n\n\ndef test_name():\n    assert name({"name": " a "}) == "a"\n',
};

interface Round { name: string; files?: Record<string, string>; plan: string; edits: Array<[file: string, from: string | null, to: string]>; shell?: Array<[file: string, text: string]>; behaviours?: unknown[] }

const whole = null;
const ROUNDS: Round[] = [
    { name: 'a rename', plan: '1. Rename `total` to `cartTotal` in `src/cart.ts` and its callers in `src/routes.ts`', edits: [['src/cart.ts', 'function total(', 'function cartTotal('], ['src/routes.ts', whole, ROUTES.replace(/total\b(?=[ (])/g, m => m === 'total' ? 'cartTotal' : m).replace('{ total }', '{ cartTotal }')], ['src/cart.test.ts', whole, TS['src/cart.test.ts'].replace(/\btotal\b/g, 'cartTotal')]] },
    { name: 'a refactor that moves a function to a file of its own', plan: '## Steps\n1. Move `describe` out of `src/cart.ts` into `src/describe.ts`\n', edits: [['src/describe.ts', whole, `import type { Item } from './cart.ts';\n\n${CART.slice(CART.indexOf('export function describe'))}`], ['src/cart.ts', whole, CART.slice(0, CART.indexOf('\nexport function describe'))], ['src/index.ts', whole, "export * from './cart.ts';\nexport * from './describe.ts';\n"]], behaviours: [{ behaviour: 'describe lives in a file of its own', step: 1, where: 'src/describe.ts: export function describe', test: 'src/describe.test.ts::says how many' }], shell: [['src/describe.test.ts', test('./describe.ts', 'describe', "test('says how many', () => assert.equal(describe([{ price: 1, count: 1 }]), '1 items'));")]] },
    { name: 'a bug fix with its test', plan: 'Fix the total when an item has no count\n\n- `src/cart.ts`: count a missing count as one\n- Test: `src/cart.test.ts`', edits: [['src/cart.ts', 'item.price * item.count', 'item.price * (item.count ?? 1)'], ['src/cart.test.ts', whole, `${TS['src/cart.test.ts']}test('a missing count is one', () => assert.equal(total([{ price: 2 } as any]), 2));\n`]], behaviours: [{ behaviour: 'a missing count is one', step: 1, where: 'src/cart.ts: item.count ?? 1', test: 'src/cart.test.ts::a missing count is one', unchanged: 'src/cart.test.ts::adds up' }] },
    { name: 'a bug fix that is a guard', plan: '# Do not crash on a missing cart\n1. Return 0 in `src/cart.ts` when there are no items\n   Proof: total(undefined) is 0', edits: [['src/cart.ts', '    let sum = 0;', '    if (!items) return 0;\n    let sum = 0;'], ['src/cart.test.ts', whole, `${TS['src/cart.test.ts']}test('no cart is 0', () => assert.equal(total(undefined as any), 0));\n`]], behaviours: [{ behaviour: 'no cart totals 0', step: 1, where: 'src/cart.ts:4', test: 'src/cart.test.ts::no cart is 0', unchanged: 'src/cart.test.ts::adds up' }] },
    { name: 'a new endpoint', plan: '# Add /describe\n## Files\n- src/routes.ts\n- docs/API.md\n## Tests\n- src/routes.test.ts', edits: [['src/routes.ts', whole, ROUTES.replace("import { total }", "import { describe, total }").replace('};\n', "    '/describe': body => ({ text: describe(body.items) }),\n};\n")], ['docs/API.md', '- /total\n', '- /total\n- /describe: the cart in words\n'], ['src/routes.test.ts', whole, test('./routes.ts', 'routes', "test('describes', () => assert.deepEqual(routes['/describe']({ items: [] }), { text: 'Empty' }));")]] },
    { name: 'documentation only', plan: '1. Explain the total in `docs/API.md`\n2. Link it from `README.md`', edits: [['docs/API.md', '- /total\n', '- /total: the sum of price times count\n'], ['README.md', 'A small shop.\n', 'A small shop. See docs/API.md.\n']] },
    { name: 'a dependency bump', plan: 'Upgrade the zod dependency to v4.', edits: [['package.json', '^3.22.0', '^4.0.0']], shell: [['pnpm-lock.yaml', 'lockfileVersion: 9\nzod: 4\n']] },
    { name: 'a translation in every language', plan: '1. Add "cart.full" to the catalogue `locales/en.json`', edits: [['locales/en.json', '"Your cart is empty"\n', '"Your cart is empty",\n  "cart.full": "Your cart is full"\n'], ['locales/de.json', '"Ihr Warenkorb ist leer"\n', '"Ihr Warenkorb ist leer",\n  "cart.full": "Ihr Warenkorb ist voll"\n']] },
    { name: 'a new helper with a barrel', plan: '1. Add `src/util/percent.ts`\n2. Use nothing else', edits: [['src/util/percent.ts', whole, 'export function percent(part: number, of: number): string {\n    if (of === 0) return "0%";\n    return `${Math.round((part / of) * 100)}%`;\n}\n'], ['src/util/index.ts', whole, "export * from './money.ts';\nexport * from './percent.ts';\n"], ['src/util/percent.test.ts', whole, test('./percent.ts', 'percent', "test('rounds', () => assert.equal(percent(1, 3), '33%'));")]], behaviours: [{ behaviour: 'percent of a part', step: 1, where: 'src/util/percent.ts:1', test: 'src/util/percent.test.ts::rounds' }] },
    { name: 'a style change', plan: 'Make the cart blue in `src/styles/cart.css`', edits: [['src/styles/cart.css', 'red', 'blue']] },
    { name: 'tests only', plan: '1. Cover `describe` in `src/cart.test.ts`', edits: [['src/cart.test.ts', whole, `${TS['src/cart.test.ts'].replace('{ total }', '{ describe, total }')}test('empty', () => assert.equal(describe([]), 'Empty'));\n`]] },
    { name: 'a whole folder', plan: 'Tidy the helpers in `src/util/`: dollars instead of euros.', edits: [['src/util/money.ts', '€', '$']] },
    { name: 'the CI file', plan: '1. Run CI on pull requests too (`.github/workflows/ci.yml`)', edits: [['.github/workflows/ci.yml', 'on: push', 'on: [push, pull_request]']] },
    { name: 'removing dead code', plan: '1. Remove `describe` from `src/cart.ts`: nothing uses it', edits: [['src/cart.ts', whole, CART.slice(0, CART.indexOf('\nexport function describe'))]] },
    { name: 'types only', plan: '1. Name the item type in `src/cart.ts`', edits: [['src/cart.ts', 'export interface Item { price: number; count: number }', '/** One line of the cart. */\nexport interface Item { price: number; count: number; name?: string }']] },
    { name: 'a plan that names no file', plan: 'Make the empty cart sound friendlier.', edits: [['src/cart.ts', "'Empty'", "'Nothing here yet'"]] },
    { name: 'a plan that names a symbol and a glob', plan: '- Change the wording in `locales/*.json`\n- `describe()` stays', edits: [['locales/en.json', 'Your cart is empty', 'Nothing in your cart'], ['locales/de.json', 'Ihr Warenkorb ist leer', 'Nichts im Warenkorb']] },
    { name: 'Python: a bug fix with its test', files: PY, plan: '1. A job without "done" is pending, in `jobs/queue.py`\n   Tests: `tests/test_queue.py`', edits: [['jobs/queue.py', 'job["done"]', 'job.get("done")'], ['tests/test_queue.py', whole, `${PY['tests/test_queue.py']}\n\ndef test_no_done():\n    assert pending([{}]) == [{}]\n`]] },
    { name: 'Python: a new function', files: PY, plan: '## Steps\n1. Add `oldest` to `jobs/queue.py` and export it\n', edits: [['jobs/queue.py', whole, `${JOB}\n\ndef oldest(jobs):\n    if not jobs:\n        return None\n    return min(jobs, key=lambda job: job["at"])\n`], ['jobs/__init__.py', whole, 'from .queue import pending\nfrom .queue import oldest\n'], ['tests/test_queue.py', whole, `${PY['tests/test_queue.py'].replace('name, pending', 'name, oldest, pending')}\n\ndef test_oldest():\n    assert oldest([{"at": 2}, {"at": 1}]) == {"at": 1}\n`]], behaviours: [{ behaviour: 'the oldest job can be asked for', step: 1, where: 'jobs/queue.py: def oldest', test: 'tests/test_queue.py::test_oldest' }] },
    { name: 'Python: a rename', files: PY, plan: '1. Rename `name` to `title` in `jobs/queue.py`', edits: [['jobs/queue.py', whole, JOB.replace('def name(', 'def title(')], ['tests/test_queue.py', whole, PY['tests/test_queue.py'].replace('import name,', 'import title,').replace('assert name(', 'assert title(')]] },
];

describe('an ordinary round under an approved plan', () => {
    it.each(ROUNDS.map(round => [round.name, round] as const))('%s', async (_name, { files = TS, plan, edits, shell = [], behaviours }) => {
        if (files === PY && !pytest) return;
        const s = new Session('claude', files);
        await s.approve(plan);
        for (const [file, from, to] of edits) {
            const now = from === null ? to : s.read(file).replace(from, to);
            if (from !== null) expect(s.read(file), file).toContain(from);
            const { before, after } = await s.edit(file, now);
            expect({ file, ask: before.ask, deny: before.deny }).toEqual({ file, ask: undefined, deny: undefined });
            expect(after!.agent + after!.person).toBe('');
        }
        for (const [file, text] of shell) expect((await s.shell('pnpm install', () => s.write(file, text))).agent).toBe('');
        if (behaviours) expect(listBehaviours(planInForce(s.dir)!, behaviours).wrong).toEqual([]);
        const stop = JSON.parse(await planAtStop({ tool: 'claude', cwd: s.dir, session: s.id }, async () => '') || '{}');
        expect(stop.reason).toBeUndefined();
        expect(openQuestions(s.dir)).toEqual([]);
        expect(planRecord(s.dir)!.behaviours.filter(b => b.proof && !['proven', 'weak', ...(PROVES ? [] : ['not-run'])].includes(b.proof.state))).toEqual([]);
    }, LONG);
});
