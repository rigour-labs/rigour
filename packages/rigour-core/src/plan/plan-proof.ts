/**
 * Whether a behaviour's test proves it: it passes with the change and fails without it. Each is run in a separate
 * copy of the repository of its own, one with the tests alone on the code as it was, one with the change; Rigour never
 * writes to the checkout. A new rule also needs a test of ordinary work, which has to pass both times.
 *
 * A test that fails without the change only because what it imports is not there yet is weak proof: it would fail for
 * any test of a new function. A test that could not run, or whose file does not load either way, is not proof of anything, and never held against the work.
 */
import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import { EXEMPT } from '../goal/goal.js';
import { ProjectFacts } from '../semantic/project-facts.js';
import { insideRepository } from './inside-repository.js';
import { KEPT_FROM, systemHere, UNCONFINED } from './confined.js';
import type { PlanDiff } from './plan-diff.js';
import { isAnyTest } from './plan-guard.js';
import { proofCopy } from './proof-copy.js';
import { NO_TIME, runnerFor, runTests, testsCalled, type NotRun, type Runner, type RunResults, type TestResult } from './plan-runners.js';
import type { Behaviour, PlanHere, Proof, TestRef } from './plan-store.js';

/** What a missing import or a missing name looks like, in each runner's words. */
const NOT_THERE = /the test file did not load|does not provide an export|Cannot find (?:module|package)|Failed to (?:resolve|load)|ERR_MODULE_NOT_FOUND|No such file|ImportError|ModuleNotFoundError|cannot import name|SyntaxError|is not a (?:function|constructor)|is not defined|has no attribute/;

interface Run { until: number; byPerson: boolean }
interface Runs { before: Map<string, RunResults>; after: Map<string, RunResults>; here: Map<string, RunResults> }

/**
 * What of a failure's message may be told: its kind, in words Rigour knows, and never the rest. An agent chose the test
 * and may read what is said here, and Rigour ran it unasked: a message can hold whatever the test could read.
 */
const kindOf = (message: string): string => {
    const known = (NOT_THERE.exec(message) ?? KEPT_FROM.exec(message))?.[0];
    return known ? ` (${known})` : '';
};
/** Whether it fails for want of a file the change adds, as a fixture it reads itself. */
const wantsItsFile = (message: string, diff: PlanDiff): boolean => /ENOENT|No such file/i.test(message) && diff.files.some(file => message.split(path.sep).join('/').includes(file));

/** What a proof was made from: the behaviour's tests and everything the plan's work changed. */
function proofKey(top: string, diff: PlanDiff, listed: Behaviour): string {
    const hash = createHash('sha256').update(JSON.stringify([diff.base, listed.test, listed.unchanged]));
    for (const file of [...new Set([...diff.files, ...refs(listed).map(r => r.file)])].sort()) {
        hash.update(`\u0000${file}\u0000`);
        try { hash.update(fs.readFileSync(path.join(top, file))); } catch { hash.update('gone'); }
    }
    return hash.digest('hex').slice(0, 16);
}

const refs = (listed: Behaviour): TestRef[] => [listed.test, listed.unchanged].filter((ref): ref is TestRef => !!ref);

/** Takes away a link in the copy on the way to `file`: what is written there would land where the link leads. */
function unlinkTheWay(copy: string, file: string): void {
    const parts = file.split('/');
    for (let i = 1; i < parts.length; i++) {
        const at = path.join(copy, ...parts.slice(0, i));
        if (fs.lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(at);
    }
}

/** Puts the files of the change into the copy, a link as a link, or takes out the ones it deleted. */
function overlay(top: string, copy: string, files: string[]): void {
    for (const file of files.filter(file => insideRepository(top, file))) {
        const from = path.join(top, file);
        const to = path.join(copy, file);
        const stat = fs.lstatSync(from, { throwIfNoEntry: false });
        if (stat?.isDirectory()) continue; // a submodule
        unlinkTheWay(copy, file);
        fs.rmSync(to, { force: true, recursive: true });
        if (!stat) continue;
        fs.mkdirSync(path.dirname(to), { recursive: true });
        if (!stat.isSymbolicLink()) fs.copyFileSync(from, to);
        else try { fs.symlinkSync(fs.readlinkSync(from), to); } catch { /* Windows lets only some make a link: the test then says it is not there */ }
    }
}

/** Runs each file with its runner: one process per package where the report says which file a test is in, else per file. */
async function runAll(top: string, root: string, files: string[], run: Run): Promise<Map<string, RunResults>> {
    const results = new Map<string, RunResults>();
    const groups = new Map<string, { runner: Parameters<typeof runTests>[0]; files: string[] }>();
    for (const file of files) {
        const runner = runnerFor(top, file);
        if ('notRun' in runner) { results.set(file, runner); continue; }
        const key = `${runner.name}:${runner.dir}:${runner.name === 'vitest' || runner.name === 'jest' ? '' : file}`;
        groups.set(key, { runner, files: [...(groups.get(key)?.files ?? []), file] });
    }
    for (const group of groups.values()) {
        const ran = await runTests(group.runner, { top, root }, group.files, run.until - Date.now(), run.byPerson);
        for (const file of group.files) results.set(file, ran);
    }
    return results;
}

/** Why no test here can start, known before a copy is made for it; undefined when one can. */
function noneStarts(top: string, tests: string[], run: Run): Map<string, RunResults> | undefined {
    const why = run.until - Date.now() < 1000 ? NO_TIME : !run.byPerson && !systemHere() ? UNCONFINED : undefined;
    const stopped = tests.map((file): [string, Runner | NotRun] => [file, runnerFor(top, file)]).map(([file, runner]): [string, NotRun | undefined] => [file, 'notRun' in runner ? runner : why]);
    return stopped.every((at): at is [string, NotRun] => !!at[1]) ? new Map(stopped) : undefined;
}

/** Runs the tests without the change and with it, each in a fresh copy: what the first run left, a file or a branch, would answer for the second. */
async function bothWays(top: string, diff: PlanDiff, tests: string[], run: Run): Promise<Runs | NotRun> {
    const stopped = noneStarts(top, tests, run);
    if (stopped) return { before: stopped, after: stopped, here: new Map() };
    const inCopy = async (files: string[]): Promise<Map<string, RunResults> | NotRun> => {
        const copy = proofCopy(top, diff.base);
        if ('notRun' in copy) return copy;
        try {
            overlay(top, copy.dir, [...new Set([...files, ...tests])]);
            return await runAll(top, copy.dir, tests, run);
        } finally {
            copy.remove();
        }
    };
    const before = await inCopy(diff.files.filter(file => isAnyTest(file) || EXEMPT.some(pattern => pattern.test(file))));
    if ('notRun' in before) return before;
    const after = await inCopy(diff.files);
    if ('notRun' in after) return after;
    // A test that fails in a clean copy can need what git ignores: the checkout itself has the last word.
    const failing = tests.filter(file => { const ran = after.get(file); return ran && 'files' in ran && (ran.files.get(file)?.message || ran.files.get(file)?.tests.some(t => t.state === 'fail')); });
    return { before, after, here: failing.length ? await runAll(top, top, failing, run) : new Map() };
}

type Seen = { state: 'pass' | 'fail' | 'skip' | 'missing'; message: string } | NotRun;

function seen(ran: RunResults | undefined, ref: TestRef): Seen {
    if (!ran) return { notRun: 'it was not run' };
    if ('notRun' in ran) return ran;
    const file = ran.files.get(ref.file);
    const tests: TestResult[] = testsCalled(file, ref.name);
    if (!tests.length) return { state: file?.message ? 'fail' : 'missing', message: file?.message ?? '' };
    const worst = tests.find(t => t.state === 'fail') ?? tests.find(t => t.state === 'skip') ?? tests[0];
    return { state: worst.state, message: worst.message };
}

const notLoaded = (ran: RunResults | undefined, ref: TestRef): boolean => !!ran && 'files' in ran && !!ran.files.get(ref.file)?.message && !testsCalled(ran.files.get(ref.file), ref.name).length;

type Verdict = Pick<Proof, 'state' | 'note'> & { again?: true };

const notRun = (why: NotRun): Verdict => ({ state: 'not-run', note: why.notRun, ...(why.again ? { again: true } : {}) });

/** How the test did with the change; undefined when it passed and the other run decides. */
function withChange(ref: TestRef, runs: Runs): Verdict | undefined {
    const after = seen(runs.after.get(ref.file), ref);
    if ('notRun' in after) {
        // Not started because the run before it used the time up: that one says why, and is no reason to try again.
        const first = seen(runs.before.get(ref.file), ref);
        return 'notRun' in first && after.again ? notRun(first) : { state: 'not-run', note: after.notRun };
    }
    if (after.state === 'pass') return undefined;
    if (after.state === 'missing') return { state: 'fails', note: `no test called "${ref.name}" ran in ${ref.file}` };
    if (after.state === 'skip') return { state: 'fails', note: `"${ref.name}" is skipped` };
    if (KEPT_FROM.test(after.message)) return { state: 'not-run', note: `"${ref.name}" needs the network, a login or files outside the repository, which a proof run does not get${kindOf(after.message)}` };
    const before = runs.before.get(ref.file);
    if (notLoaded(runs.after.get(ref.file), ref) && notLoaded(before, ref)) return { state: 'not-run', note: `${ref.file} does not load, with or without the change${kindOf(after.message)}` };
    const here = seen(runs.here.get(ref.file), ref);
    if ('state' in here && here.state === 'fail' && KEPT_FROM.test(here.message)) return { state: 'not-run', note: `"${ref.name}" fails in a clean copy of your checkout, and may only read the checkout itself${kindOf(here.message)}` };
    if ('state' in here && here.state === 'pass') return { state: 'not-run', note: `"${ref.name}" passes in your checkout and not in a clean copy of it, so it could not be tried without the change` };
    return { state: 'fails', note: `"${ref.name}" fails with the change${kindOf(after.message)}: run it to see why` };
}

function actsVerdict(ref: TestRef, runs: Runs, diff: PlanDiff): Verdict {
    const stopped = withChange(ref, runs);
    if (stopped) return stopped;
    const before = seen(runs.before.get(ref.file), ref);
    if ('notRun' in before) return notRun(before);
    if (before.state === 'pass') return { state: 'no-difference', note: `"${ref.name}" passes without the change too, so it does not test it` };
    if (before.state === 'skip') return { state: 'not-run', note: `"${ref.name}" is skipped without the change` };
    if (before.state === 'missing' || NOT_THERE.test(before.message) || wantsItsFile(before.message, diff)) return { state: 'weak', note: `without the change "${ref.name}" fails because what it uses is not there yet${kindOf(before.message)}` };
    return { state: 'proven', note: `"${ref.name}" passes with the change and fails without it` };
}

/** Whether all of it is in files the change made: nothing worked there before. */
function isNewCode(top: string, diff: PlanDiff, listed: Behaviour): boolean {
    return listed.where.length > 0 && [...new Set(listed.where.map(at => at.file))].every(file => {
        const added = new Set(diff.added.filter(at => at.file === file).map(at => at.line));
        if (!added.size || diff.removed[file]) return false;
        return fs.readFileSync(path.join(top, file), 'utf8').split('\n').every((text, i) => !text.trim() || added.has(i + 1));
    });
}

/** `mustPass`: the behaviour changes what was there, so its ordinary work has to pass on the code as it was. */
function ordinaryVerdict(ref: TestRef, runs: Runs, mustPass: boolean): Verdict | undefined {
    const stopped = withChange(ref, runs);
    if (stopped) return stopped;
    const before = seen(runs.before.get(ref.file), ref);
    if ('notRun' in before) return notRun(before);
    if (before.state === 'fail' && NOT_THERE.test(before.message)) {
        return mustPass ? { state: 'no-difference', note: `"${ref.name}" could not run on the code as it was${kindOf(before.message)}, so it does not show ordinary work is unchanged: name one from a file that needs nothing the change adds` } : undefined;
    }
    return before.state === 'pass' ? undefined : { state: 'no-difference', note: `"${ref.name}" does not pass without the change, so it is not a test of ordinary work` };
}

function verdictOf(listed: Behaviour, runs: Runs, isNew: boolean, diff: PlanDiff): Verdict {
    const ordinary = listed.unchanged ? ordinaryVerdict(listed.unchanged, runs, listed.rule && !isNew) : undefined;
    const acts = actsVerdict(listed.test!, runs, diff);
    if (!ordinary || acts.state === 'fails' || acts.state === 'no-difference') return acts;
    return ordinary;
}

/** The change is in a package the test only reaches through its installed copy, which is the checkout's own. */
function reachesAcross(top: string, diff: PlanDiff, listed: Behaviour): boolean {
    const facts = new ProjectFacts(top);
    const home = facts.packageDir(listed.test!.file);
    return !!home && listed.where.length > 0 && listed.where.every(at => facts.packageDir(at.file) !== home) && diff.files.length > 0;
}

/** The behaviours whose proof is missing or out of date, run together and given their proof. */
export async function prove(here: PlanHere, diff: PlanDiff, options: { timeoutMs: number; again?: boolean; byPerson?: boolean }): Promise<Map<string, Proof>> {
    const proofs = new Map<string, Proof>();
    const due = here.plan.behaviours.filter(listed => listed.test && !listed.no).filter(listed => options.again || listed.proof?.of !== proofKey(here.top, diff, listed));
    if (!due.length) return proofs;
    const tests = [...new Set(due.flatMap(refs).map(ref => ref.file))];
    const runs = await bothWays(here.top, diff, tests, { until: Date.now() + options.timeoutMs, byPerson: !!options.byPerson });
    for (const listed of due) {
        let { again, ...verdict }: Verdict = 'notRun' in runs ? notRun(runs) : verdictOf(listed, runs, isNewCode(here.top, diff, listed), diff);
        if (verdict.state === 'no-difference' && reachesAcross(here.top, diff, listed)) verdict = { state: 'not-run', note: 'the change is in another package than its test, which uses the one installed from your checkout both times' };
        proofs.set(listed.behaviour, { ...verdict, of: again ? '' : proofKey(here.top, diff, listed) });
    }
    return proofs;
}
