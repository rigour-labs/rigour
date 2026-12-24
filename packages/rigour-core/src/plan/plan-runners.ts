/**
 * Runs named tests with the project's own runner and reads what each did: vitest, jest, Node's own, pytest and unittest. Only
 * what is installed runs, never a download, and with less than the person's own shell has (confined.ts). What could not run says why, and is never taken for a pass or a failure.
 */
import { execa } from 'execa';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { ProjectFacts } from '../semantic/project-facts.js';
import { installedBin } from '../utils/installed-bin.js';
import { PYTHON_TESTS } from './python-tests.js';
import { confined, NOT_CONFINED, UNCONFINED, withoutSecrets, type Command } from './confined.js';

export interface TestResult { name: string; state: 'pass' | 'fail' | 'skip'; message: string }
/** A test file's results; `message` when the file itself did not load. */
export interface FileResult { tests: TestResult[]; message?: string }
/** Why there is no result. `again`: nothing was started, so the next finish tries again, which may be outside the agent's sandbox or after an install. */
export interface NotRun { notRun: string; again?: true }
export type RunResults = { files: Map<string, FileResult> } | NotRun;

type RunnerName = 'vitest' | 'jest' | 'node' | 'python';
export interface Runner { name: RunnerName; /** Where it runs, from the repository's top. */ dir: string }

/** What says where a Python project starts: its tests are run from there, as a person does. */
const PYTHON_PROJECT = ['pytest.ini', 'pyproject.toml', 'tox.ini', 'setup.cfg', 'setup.py'];
/** Runners Rigour does not run. A package that declares one is not given another package's vitest or jest. */
const OTHER_RUNNERS = ['mocha', 'ava', 'jasmine', 'karma', 'tap', 'uvu', 'cypress', '@playwright/test', 'playwright'];

/** The folders from `dir` (from the repository's top) up to the top itself, `''`. */
function upFrom(dir: string): string[] {
    const parts = dir === '.' ? [] : dir.split('/').filter(Boolean);
    return [...parts.map((_, i) => parts.slice(0, parts.length - i).join('/')), ''];
}

/** The runner a test file belongs to, or why there is none. */
export function runnerFor(top: string, file: string): Runner | NotRun {
    if (file.endsWith('.py')) return { name: 'python', dir: upFrom(path.posix.dirname(file)).find(dir => PYTHON_PROJECT.some(name => fs.existsSync(path.join(top, dir, name)))) ?? '' };
    if (!/\.[cm]?[jt]sx?$/.test(file)) return { notRun: `Rigour does not know how to run ${path.posix.basename(file)}` };
    const facts = new ProjectFacts(top);
    const dir = path.relative(top, facts.packageDir(file) ?? top).split(path.sep).join('/');
    let text = '';
    try { text = fs.readFileSync(path.join(top, file), 'utf8'); } catch { return { notRun: `${file} is not there` }; }
    if (/['"]node:test['"]/.test(text)) return { name: 'node', dir };
    // The package's own choice before what is installed above it: a workspace can hold both.
    const known = ['vitest', 'jest'] as const;
    const declared = known.filter(name => facts.declares(file, name));
    const other = declared.length ? undefined : OTHER_RUNNERS.find(name => facts.declares(file, name));
    if (other) return { notRun: `its package tests with ${other}, which Rigour does not run` };
    for (const name of [...declared, ...known]) if (installedBin(path.join(top, dir), path.resolve(top), name)) return { name, dir };
    return { notRun: 'neither vitest nor jest is installed here', again: true };
}

/** The Python that has the project's packages: its own environment first, the one nearest to where it runs. */
function pythonOf(top: string, dir: string): string {
    const bin = process.platform === 'win32' ? ['Scripts', 'python.exe'] : ['bin', 'python'];
    const own = [process.env.VIRTUAL_ENV, ...upFrom(dir).flatMap(up => [path.join(top, up, '.venv'), path.join(top, up, 'venv')])].filter((at): at is string => !!at).map(at => path.join(at, ...bin)).find(file => fs.existsSync(file));
    return own ?? (process.platform === 'win32' ? 'python' : 'python3');
}

/** `top` is the person's checkout, whose installed tools serve the copy at `root`. */
function commandFor(runner: Runner, at: { top: string; root: string }, files: string[], report: string): Command | undefined {
    const cwd = path.join(at.root, runner.dir);
    const named = files.map(file => path.relative(cwd, path.join(at.root, file)));
    if (runner.name === 'python') {
        // The copy's code before an installed one: a project installed in place would answer with the checkout's.
        const paths = [...new Set([cwd, path.join(cwd, 'src'), at.root, path.join(at.root, 'src')]), process.env.PYTHONPATH].filter(Boolean).join(path.delimiter);
        return { bin: pythonOf(at.top, runner.dir), args: ['-c', PYTHON_TESTS, report, ...named], env: { PYTHONPATH: paths, PYTHONDONTWRITEBYTECODE: '1' } };
    }
    if (runner.name === 'node') {
        const tsx = named.some(file => /\.[cm]?tsx?$/.test(file)) && installedBin(cwd, at.root, 'tsx') ? ['--import', 'tsx'] : [];
        return { bin: process.execPath, args: [...tsx, '--test', '--test-reporter=junit', `--test-reporter-destination=${report}`, ...named] };
    }
    const bin = installedBin(cwd, at.root, runner.name);
    if (!bin) return undefined;
    return { bin, args: runner.name === 'vitest' ? ['run', '--reporter=json', `--outputFile=${report}`, ...named] : ['--json', `--outputFile=${report}`, '--runTestsByPath', ...named] };
}

export const NO_TIME: NotRun = { notRun: 'there was no time left', again: true };

/** The one thing repeated of a runner that ended without a report: the rest can be a test's own words (plan-proof.ts). */
const NOT_INSTALLED = /pytest is not installed/;

/** `byPerson`: a person asked for this run, so it also goes ahead where nothing can confine it. */
export async function runTests(runner: Runner, at: { top: string; root: string }, files: string[], timeoutMs: number, byPerson = false): Promise<RunResults> {
    if (timeoutMs < 1000) return NO_TIME;
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'rigour-tests-'));
    const report = path.join(folder, 'report');
    try {
        const plain = commandFor(runner, at, files, report);
        if (!plain) return { notRun: `${runner.name} is not installed here`, again: true };
        const cwd = path.join(at.root, runner.dir);
        const command = confined(plain, { ...at, cwd, tmp: folder }) ?? (byPerson ? plain : undefined);
        if (!command) return UNCONFINED;
        const run = await execa(command.bin, command.args, { cwd, extendEnv: false, env: { ...withoutSecrets(), TMPDIR: folder, TEMP: folder, TMP: folder, CI: '1', FORCE_COLOR: '0', NODE_TEST_CONTEXT: undefined, ...command.env }, timeout: timeoutMs, reject: false, stdin: 'ignore' });
        if (run.timedOut) return { notRun: `the tests took longer than ${Math.round(timeoutMs / 1000)} s` };
        const text = fs.existsSync(report) ? fs.readFileSync(report, 'utf8') : '';
        if (!text.trim()) {
            const said = `${run.stderr ?? ''}\n${run.stdout ?? ''}`.trim().split('\n')[0]?.slice(0, 200);
            const started = (run.exitCode !== undefined || !!run.signal) && !NOT_CONFINED.test(said);
            return { notRun: `${runner.name === 'python' ? 'Python' : runner.name} gave no result: ${started ? NOT_INSTALLED.exec(said)?.[0] ?? 'run it to see why' : said || 'it did not start'}`, ...(started ? {} : { again: true as const }) };
        }
        return { files: runner.name === 'vitest' || runner.name === 'jest' ? readJson(text, at.root) : readJunit(text, files) };
    } finally {
        fs.rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
    }
}

const real = (file: string): string => { try { return fs.realpathSync.native(file); } catch { return path.resolve(file); } };

/** Jest's report, which vitest writes too. */
function readJson(text: string, root: string): Map<string, FileResult> {
    const report = JSON.parse(text) as { testResults?: Array<{ name: string; message?: string; assertionResults?: Array<{ fullName: string; status: string; failureMessages?: string[] }> }> };
    return new Map((report.testResults ?? []).map(file => [path.relative(real(root), real(file.name)).split(path.sep).join('/'), {
        tests: (file.assertionResults ?? []).map(test => ({ name: test.fullName.trim(), state: test.status === 'passed' ? 'pass' as const : test.status === 'failed' ? 'fail' as const : 'skip' as const, message: (test.failureMessages ?? []).join('\n') })),
        ...(file.message ? { message: file.message } : {}),
    }]));
}

const asText = (text: string): string => text.replace(/&#(x?)([0-9a-f]+);/gi, (_, hex: string, code: string) => String.fromCodePoint(parseInt(code, hex ? 16 : 10)))
    .replace(/&(lt|gt|quot|apos);/g, (_, name: string) => ({ lt: '<', gt: '>', quot: '"', apos: "'" })[name]!).replace(/&amp;/g, '&');

/** A JUnit report (Python's, Node's). Neither names the file of a test the same way, so each file gets every result. */
function readJunit(text: string, files: string[]): Map<string, FileResult> {
    const tests = [...text.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)].map(([, attributes, body = '']): TestResult => {
        const name = asText(/\bname="([^"]*)"/.exec(attributes)?.[1] ?? '');
        const failed = /<(?:failure|error)\b/.test(body);
        return { name, state: failed ? 'fail' : /<skipped\b/.test(body) ? 'skip' : 'pass', message: failed ? asText(body.replace(/<[^>]+>/g, ' ')) + asText(/\bmessage="([^"]*)"/.exec(body)?.[1] ?? '') : '' };
    });
    // A file that does not load is a failed test that carries the file's name.
    const broken = tests.filter(t => t.state === 'fail' && files.some(file => t.name.endsWith(path.posix.basename(file)) || t.name.endsWith(file.replace(/\.py$/, '').replace(/\//g, '.')) || t.name.endsWith(path.posix.basename(file, '.py'))));
    return new Map(files.map(file => [file, { tests: tests.filter(t => !broken.includes(t)), ...(broken.length ? { message: `the test file did not load: ${broken.map(t => t.message.replace(/\s+/g, ' ').trim()).join('; ')}` } : {}) }]));
}

/** The tests a name means: by its whole name, its own title, or each case of a table. */
export function testsCalled(found: FileResult | undefined, name: string): TestResult[] {
    const wanted = name.replace(/^.*::/, '').trim();
    const all = found?.tests ?? [];
    const exact = all.filter(t => t.name === wanted);
    return exact.length ? exact : all.filter(t => t.name.endsWith(` ${wanted}`) || t.name.startsWith(`${wanted}[`) || t.name.includes(wanted));
}
