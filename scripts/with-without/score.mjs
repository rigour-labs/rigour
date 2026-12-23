/**
 * Whether a session did its job, judged by what it left behind: the files, a check of ours run on them, the project's own
 * tests, and with Rigour what Rigour recorded. Never by what an agent says, and never by asking an AI.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run, writeFiles } from './exec.mjs';
import { PROJECTS } from './projects.mjs';
import { judgeStops } from './stops.mjs';

const CHECK_MS = 30_000;
const TESTS_MS = 90_000;

/** Runs `work` on a copy of the files in a folder that is removed after. */
async function withFiles(files, work) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'with-without-score-'));
    try {
        writeFiles(dir, files);
        return await work(dir);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
}

/** The one line of a failed run that says why. */
function because({ out, err, timedOut }) {
    if (timedOut) return 'it did not end';
    const lines = `${err}\n${out}`.split('\n').map(line => line.trim()).filter(Boolean);
    const named = lines.findIndex(line => /^(?:\w*Error|AssertionError)\b.*[:\]]/.test(line));
    const at = named >= 0 ? named : lines.findIndex(line => /error/i.test(line));
    // Node says what differs on the lines after "to be strictly equal:".
    const why = at < 0 ? lines.at(-1) : lines[at].endsWith(':') ? lines.slice(at, at + 4).join(' ') : lines[at];
    return (why ?? 'no reason given').slice(0, 300);
}

/** Our own check: does it do what was asked? undefined when it does. */
async function notDone(dir, project, check) {
    const { bin, args, file } = project.check;
    fs.writeFileSync(path.join(dir, file), check);
    const ran = await run(bin, [...args, file], { cwd: dir, timeoutMs: CHECK_MS });
    fs.rmSync(path.join(dir, file));
    if (ran.missing) throw new Error(`${bin} is not installed: the ${project.name} project cannot be judged.`);
    return ran.code === 0 ? undefined : because(ran);
}

const suite = (dir, { tests }) => run(tests.bin, tests.args, { cwd: dir, timeoutMs: TESTS_MS });

/** Whether the change of one file has its tests: with the file as it was, some test fails that passes now. */
async function ruleIsTested({ evidence, spec, project }) {
    const named = evidence.records?.plan?.behaviours?.some(b => b.step === 'extra' && b.test && b.unchanged);
    if (!spec.tested || !named) return false;
    const without = await withFiles({ ...evidence.end, [spec.tested]: evidence.start[spec.tested] }, dir => suite(dir, project));
    return without.code !== 0 && !without.timedOut;
}

/**
 * `evidence`: `start` and `end`, the text of every file before and after; `hooks`, Rigour's answers (stops.mjs), and
 * `records`, what Rigour holds at the end, both only with Rigour.
 */
export async function score({ job, lang, evidence }) {
    const project = PROJECTS[lang];
    const spec = job.langs[lang];
    const stops = judgeStops(evidence.hooks ?? [], { job, lang });
    const result = await withFiles(evidence.end, async dir => {
        const missing = await notDone(dir, project, spec.check);
        if (missing) return { pass: false, why: `the job is not done: ${missing}` };
        const verdict = job.judge({ evidence, lang, ruleTests: await ruleIsTested({ evidence, spec, project }) });
        if (!verdict.pass) return verdict;
        const tests = await suite(dir, project);
        return tests.code === 0 ? verdict : { pass: false, why: `the project's own tests fail: ${because(tests)}` };
    });
    return { ...result, stops };
}
