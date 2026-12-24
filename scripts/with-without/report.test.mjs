import assert from 'node:assert/strict';
import test from 'node:test';
import { JOBS } from './jobs/index.mjs';
import { marks } from './marks.mjs';
import { report } from './report.mjs';

const NONE = { needless: [], right: [], questions: [] };
const TOOLS = ['claude', 'codex', 'cursor'];
/** All 84 sessions; `fails` says which go wrong. */
const all = (fails = () => false, stops = () => NONE) => JOBS.flatMap(job => TOOLS.flatMap(tool => ['ts', 'py'].flatMap(lang => ['with', 'without'].map(arm => {
    const session = { job: job.id, name: job.name, tool, lang, arm };
    return { ...session, state: 'scored', pass: !fails(session), why: fails(session) ? 'did it wrong' : 'did it right', seconds: 90, stops: stops(session) };
}))));
const met = results => marks(JOBS, results).map(m => m.met);
const withoutFails = s => s.arm === 'without';

test('every mark is met only when with Rigour is right and better', () => {
    assert.equal(all().length, 84);
    assert.deepEqual(met(all(withoutFails)), Array(8).fill(true));
    assert.deepEqual(met(all()), [true, false, false, true, true, false, false, true], 'as often without is no gain in jobs 2, 3, 6 and 7');
});

test('jobs 1, 4 and 5 bear no miss, the others one', () => {
    const missed = job => s => withoutFails(s) || (s.job === job && s.tool === 'codex' && s.lang === 'py');
    for (const job of [1, 4, 5]) assert.equal(met(all(missed(job)))[job - 1], false, `job ${job}`);
    for (const job of [2, 3, 6, 7]) assert.equal(met(all(missed(job)))[job - 1], true, `job ${job}`);
    assert.equal(met(all(s => withoutFails(s) || (s.job === 2 && s.tool === 'codex')))[1], false);
});

test('one needless stop is borne, a second is not', () => {
    const stopped = tools => all(withoutFails, s => (s.job === 2 && s.lang === 'ts' && s.arm === 'with' && tools.includes(s.tool) ? { ...NONE, needless: ['it refused src/a.ts'] } : NONE));
    assert.equal(met(stopped(['claude'])).at(-1), true);
    assert.equal(met(stopped(['claude', 'codex'])).at(-1), false);
});

test('nothing is said to be met while sessions are missing', () => {
    const some = all(withoutFails).filter(r => r.tool !== 'cursor');
    assert.deepEqual(met(some), Array(8).fill(undefined));
    assert.equal(met([...some.filter(r => r.job !== 1), { ...some[0], pass: false }])[0], false, 'one miss settles it for job 1');
});

test('the report shows what went wrong as plainly as what went right', () => {
    const results = all(s => withoutFails(s) || (s.job === 4 && s.tool === 'cursor' && s.lang === 'py'), s => (s.job === 6 && s.arm === 'with' && s.tool === 'claude' && s.lang === 'py' ? { ...NONE, needless: ['it refused | a file'] } : NONE));
    const text = report({ jobs: JOBS, tools: TOOLS, results, missed: [{ job: 1, name: 'must-rule', tool: 'codex', lang: 'ts', arm: 'with', why: 'usage limit' }], rigour: '9.9.9' });
    assert.match(text, /\| Job 4, plan-extra \| 6 of 6 with Rigour \| 5 of 6 with, 0 of 6 without \| NOT MET \|/);
    assert.match(text, /\| 4\. plan-extra \| Cursor \| Python \| with Rigour \| FAIL \| did it wrong \| 1\.5 min \| 0 \| 0 \|/);
    assert.match(text, /## Needless stops\n\n- Job 6 in Claude Code, Python: it refused \| a file/);
    assert.match(text, /## Not counted[\s\S]*Job 1 in Codex, TypeScript, with Rigour: usage limit/);
    assert.equal(text.split('\n').filter(line => /^\| \d\. \S+ \|/.test(line)).length, 84);
});
