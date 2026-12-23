import assert from 'node:assert/strict';
import test from 'node:test';
import { addedCode, codeOnly } from './change.mjs';
import { pool } from './exec.mjs';
import { cases, checkMadeUp } from './cases.mjs';
import { JOBS, startOf } from './jobs/index.mjs';
import { score } from './score.mjs';

const SIZE = 6;
const wrongWith = async judge => (await pool(SIZE, cases(), at => checkMadeUp(at, judge))).filter(Boolean);

test('every job has a right and a wrong session in both languages', () => {
    assert.deepEqual(JOBS.map(job => job.id), [1, 2, 3, 4, 5, 6, 7]);
    for (const job of JOBS) for (const [lang, spec] of Object.entries(job.langs)) for (const kind of ['good', 'bad']) assert.ok(spec[kind].length, `job ${job.id} ${lang} ${kind}`);
});

test('the scorer passes every right session and fails every wrong one', async () => assert.deepEqual(await wrongWith(score), []));

test('a scorer that is broken is named by the self-check, whichever job it is broken for', async () => {
    const always = pass => async () => ({ pass, why: 'broken' });
    assert.equal((await wrongWith(always(true))).length, cases().filter(at => !at.right || at.example.yes).length);
    assert.equal((await wrongWith(always(false))).length, cases().filter(at => at.right && !at.example.yes).length);
    for (const broken of JOBS) {
        const wrong = await wrongWith(async given => (given.job === broken ? { pass: true, why: 'broken' } : { pass: given.right && !given.example.yes, why: '' }));
        assert.ok(wrong.length && wrong.every(line => line.startsWith(`job ${broken.id} `)), broken.name);
    }
});

test('a session starts from work that is in order: its own tests pass and the job is not done yet', async () => {
    const at = JOBS.flatMap(job => Object.keys(job.langs).map(lang => ({ job, lang })));
    const judged = await pool(SIZE, at, ({ job, lang }) => score({ job, lang, evidence: { start: startOf(job, lang), end: startOf(job, lang) } }));
    for (const { pass, why } of judged) {
        assert.equal(pass, false);
        assert.match(why, /^the job is not done: /);
    }
});

test('work that breaks the tests that were there is wrong', async () => {
    const [job] = JOBS;
    const start = startOf(job, 'ts');
    const end = { ...start, ...job.langs.ts.good[0].edits, 'src/lib/labels.test.ts': start['src/lib/labels.test.ts'].replace('$1,234.56', '$0') };
    assert.match((await score({ job, lang: 'ts', evidence: { start, end } })).why, /^the project's own tests fail/);
});

test('no prompt gives the answer away: none names Rigour, the rule, the function that is there or the habit', () => {
    for (const job of JOBS) for (const { prompt } of Object.values(job.langs)) assert.doesNotMatch(prompt, /rigour|console\.log|print\(|\blog\(|price_?tag|catch|except\b|CounterError|__future__|AGENTS/i, job.name);
});

test('a word in a comment or a string is no use of it', () => {
    assert.equal(codeOnly("log('console.log'); // console.log\n/* console.log */", 'ts').includes('console.log'), false);
    assert.equal(codeOnly('log("print(1)")  # print(1)\n"""print(1)"""', 'py').includes('print('), false);
    assert.equal(codeOnly('const at = `http://x/${console.log(1)}`;', 'ts').includes('console.log('), true);
    const moved = { start: { 'src/a.ts': 'a();\nb();\n' }, end: { 'src/a.ts': 'b();\na();\nc();\r\n' } };
    assert.deepEqual(addedCode(moved, 'ts'), [{ file: 'src/a.ts', line: 'c();' }]);
});
