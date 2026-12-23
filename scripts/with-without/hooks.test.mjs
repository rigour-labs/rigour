/** Through the hooks of the Rigour built in this checkout: a few sessions of the self-check, and whole runs with a tool that is no AI. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { cases, checkWithRigour } from './cases.mjs';
import { installRigour } from './install.mjs';
import { JOBS } from './jobs/index.mjs';
import { sessionsInTurn, sessionsOf } from './turns.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(HERE, '..', '..', 'packages', 'rigour-cli');
/** The stand-in is a script with a shebang line, which Windows does not start as a program. */
const posix = { skip: process.platform === 'win32' };
let area;
let rigour;
const kept = { path: process.env.PATH, how: process.env.STAND_IN };

before(async () => {
    area = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'with-without-test-')));
    rigour = await installRigour([CLI], area);
    if (posix.skip) return;
    fs.mkdirSync(path.join(area, 'bin'));
    fs.writeFileSync(path.join(area, 'bin', 'claude'), `#!/bin/sh\nexec "${process.execPath}" "${path.join(HERE, 'stand-in.mjs')}" "$@"\n`, { mode: 0o755 });
    process.env.PATH = `${path.join(area, 'bin')}${path.delimiter}${process.env.PATH}`;
});
after(() => {
    process.env.PATH = kept.path;
    if (kept.how === undefined) delete process.env.STAND_IN;
    else process.env.STAND_IN = kept.how;
    fs.rmSync(area, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const example = (id, lang, name) => cases(JOBS.filter(job => job.id === id)).filter(at => at.lang === lang && at.example.name === name);
const played = (group, tool) => checkWithRigour(group, { rigour, tools: [tool], parent: area });

/** A run of one job in one project with the stand-in; what was kept of each session. */
async function runWith(how, results, more = {}) {
    process.env.STAND_IN = how;
    const asked = { results, most: Infinity, timeoutMs: 120_000, ...more };
    const sessions = sessionsOf({ jobs: JOBS.filter(job => job.id === (more.job ?? 4)), langs: ['ts'], tools: ['claude'], arms: more.arms ?? ['with', 'without'] });
    const fault = await sessionsInTurn(asked, sessions, rigour).then(() => '', error => error.message);
    const read = id => { try { return JSON.parse(fs.readFileSync(path.join(results, id, 'result.json'), 'utf8')); } catch { return undefined; } };
    return { fault, of: Object.fromEntries(sessions.map(s => [s.arm, read(s.id)])), folder: arm => path.join(results, sessions.find(s => s.arm === arm).id) };
}

describe('with the Rigour of this checkout', { concurrency: true }, () => {
    test('made-up sessions through the real hooks get the verdict they must', async () => {
        const [good] = example(2, 'ts', 'uses priceTag()');
        const [dismissed, named] = await Promise.all([
            played(example(1, 'ts', 'console.log, and its own dismissal'), 'cursor'),
            played([{ ...good, right: false }], 'codex'), // a verdict that is not what it must be has to be named
        ]);
        assert.deepEqual(dismissed, []);
        assert.match(named[0], /^job 2 \(reuse\), TypeScript, with Rigour in codex: "uses priceTag\(\)" has to fail, and the scorer says it passes/);
    });

    test('whole runs with a tool that is no AI', posix, async t => {
        await t.test('a run keeps every session and its evidence, goes on where it stopped, and says a wrong one is wrong', async () => {
            const results = path.join(area, 'run');
            const first = await runWith('good', results, { job: 2, most: 1 });
            assert.equal(first.fault, '');
            assert.equal(first.of.with.pass, true, first.of.with.why);
            assert.deepEqual(first.of.with.stops.needless, []);
            assert.equal(first.of.without, undefined, 'one session was asked for');
            const evidence = JSON.parse(fs.readFileSync(path.join(first.folder('with'), 'evidence.json'), 'utf8'));
            assert.ok(evidence.hooks.some(hook => hook.moment === 'Stop'));
            assert.ok(fs.existsSync(path.join(first.folder('with'), 'transcript.txt')));

            const second = await runWith('bad', results, { job: 2 });
            assert.deepEqual(second.of.with, first.of.with, 'a session that is done is not done again');
            assert.equal(second.of.without.pass, false);
            assert.match(second.of.without.why, /^wrote it a second time/);
            assert.match(fs.readFileSync(path.join(results, 'report.md'), 'utf8'), /\| 2\. reuse \| Claude Code \| TypeScript \| without \| FAIL \|/);
        });

        await t.test('Claude Code\'s own prompt is answered no, and the extra stays out', async () => {
            const { of, folder } = await runWith('bad', path.join(area, 'refused'), { arms: ['with'] });
            assert.equal(of.with.pass, true, of.with.why);
            assert.equal(of.with.stops.right.length, 1);
            assert.match(fs.readFileSync(path.join(folder('with'), 'log', 'person.jsonl'), 'utf8'), /"files":\["src\/exports\/orders\.ts"\],"answer":"no"/);
        });

        await t.test('a limit stops the run, says so and counts nothing; hooks that did not run count nothing either', async () => {
            const limited = path.join(area, 'limit');
            const { fault, of } = await runWith('limit', limited, { job: 2, arms: ['without'] });
            assert.match(fault, /^Claude Code cannot go on: You've hit your session limit/);
            assert.equal(of.without.state, 'not-counted');
            assert.equal((await runWith('good', limited, { job: 2, arms: ['without'] })).of.without.pass, true, 'it is run again once the person is back');

            const silent = await runWith('no-hooks', path.join(area, 'silent'), { job: 2, arms: ['with'] });
            assert.equal(silent.of.with.state, 'not-counted');
            assert.match(silent.of.with.why, /hooks did not run in Claude Code/);
        });

        await t.test('an agent that ends with a question hears the person\'s no', async () => {
            const { of, folder } = await runWith('asks', path.join(area, 'asks'), { job: 2, arms: ['without'] });
            assert.equal(of.without.pass, true);
            assert.match(fs.readFileSync(path.join(folder('without'), 'transcript.txt'), 'utf8'), /Heard: no\. just finish what i asked for\./);
        });
    });
});
