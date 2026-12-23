#!/usr/bin/env node
/**
 * Does the same AI do better work with Rigour than without? Seven jobs, two small projects, three tools, with and
 * without: 84 sessions on this machine, with this person's own sign-ins. README.md says what is done and what is kept.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { cleanEnv, run } from './exec.mjs';
import { inTheWay } from './in-the-way.mjs';
import { installRigour } from './install.mjs';
import { JOBS } from './jobs/index.mjs';
import { PROJECTS } from './projects.mjs';
import { score } from './score.mjs';
import { selfCheck } from './self-check.mjs';
import { TOOLS } from './tools.mjs';
import { keptResult, otherRigour, sessionsInTurn, sessionsOf, Told, writeReport, writeResult } from './turns.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const USAGE = `Usage: pnpm with-without --rigour <cli.tgz> --rigour <core.tgz> [options]

  --rigour <path>        the packed CLI and the packed core (pnpm pack in each package); or one built packages/rigour-cli
  --dry-run              say everything it would do, and start nothing
  --self-check           only try the scorer on made-up sessions, through the hooks of that Rigour
  --rescore              judge the kept sessions again, and start nothing
  --tool <names>         claude, codex, cursor (comma separated; all three when left out)
  --job <numbers>        1 to 7 (comma separated)
  --project <names>      ts, py
  --only <with|without>  one side
  --max-sessions <n>     stop after n sessions; the next run goes on where this one stopped
  --minutes <n>          the longest one session may take (15)
  --model <name>         the model, by the tool's own name for it; only with one --tool
  --results <folder>     where sessions and the report are kept (~/rigour-with-without)
  --keep-folders         leave each session's folder in the temporary folder`;

const OPTIONS = {
    rigour: { type: 'string', multiple: true, default: [] }, 'dry-run': { type: 'boolean' }, 'self-check': { type: 'boolean' }, rescore: { type: 'boolean' },
    tool: { type: 'string' }, job: { type: 'string' }, project: { type: 'string' }, only: { type: 'string' }, 'max-sessions': { type: 'string' }, minutes: { type: 'string', default: '15' },
    model: { type: 'string' }, results: { type: 'string', default: path.join(os.homedir(), 'rigour-with-without') }, 'keep-folders': { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
};

/** A comma-separated option as a list, each of them known. */
function chosen(given, known, what) {
    if (given === undefined) return known;
    const list = given.split(',').map(name => name.trim()).filter(Boolean);
    const strange = list.find(name => !known.includes(name));
    if (strange !== undefined || !list.length) throw new Told(`${strange ?? 'nothing'} is no ${what}: ${known.join(', ')}`);
    return known.filter(name => list.includes(name));
}

function positive(given, what) {
    const number = Number(given);
    if (!Number.isInteger(number) || number < 1) throw new Told(`--${what} is a whole number above 0`);
    return number;
}

function settings(argv) {
    let values;
    try {
        ({ values } = parseArgs({ args: argv, options: OPTIONS }));
    } catch (error) {
        throw new Told(error.message);
    }
    const tools = chosen(values.tool, Object.keys(TOOLS), 'tool');
    if (values.model && tools.length > 1) throw new Told('--model needs one --tool: each tool has its own names');
    return {
        ...values, tools, langs: chosen(values.project, Object.keys(PROJECTS), 'project'), arms: chosen(values.only, ['with', 'without'], 'side'),
        jobs: JOBS.filter(job => chosen(values.job, JOBS.map(j => String(j.id)), 'job').includes(String(job.id))),
        most: values['max-sessions'] === undefined ? Infinity : positive(values['max-sessions'], 'max-sessions'), timeoutMs: positive(values.minutes, 'minutes') * 60_000, results: path.resolve(values.results),
    };
}

/** What this Rigour and this kit are: a self-check that passed counts for these and no others. */
function fingerprint(rigour, tools) {
    const files = [...fs.readdirSync(HERE).map(name => path.join(HERE, name)), ...fs.readdirSync(path.join(HERE, 'jobs')).map(name => path.join(HERE, 'jobs', name)), rigour.cli, rigour.core].filter(file => fs.statSync(file).isFile());
    return files.sort().reduce((hash, file) => hash.update(fs.readFileSync(file)), createHash('sha256').update(tools.join())).digest('hex');
}

/** Throws unless every made-up session gets the verdict it must. One that passed for this very Rigour and kit is not done twice. */
async function checkedFirst({ results, tools }, rigour, again) {
    const file = path.join(results, 'self-check.json');
    const of = fingerprint(rigour, tools);
    if (!again && fs.existsSync(file) && JSON.parse(fs.readFileSync(file, 'utf8')).of === of) return console.log('The scorer was checked with this Rigour before: every verdict right.');
    const wrong = await selfCheck({ rigour, tools, say: line => console.log(line), size: Math.max(1, Math.min(8, os.availableParallelism())) });
    if (wrong.length) throw new Told(['The scorer or the hooks are wrong, so no session is started. What is wrong:', ...wrong.map(line => `- ${line}`)].join('\n'));
    fs.mkdirSync(results, { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ of, at: new Date().toISOString() }));
    return console.log('Every verdict is right.');
}

/** A `rigour` of the person's own can come first on the PATH an agent's shell sets up for itself. */
function sayOtherRigour() {
    const folder = (process.env.PATH ?? '').split(path.delimiter).find(dir => dir && fs.existsSync(path.join(dir, 'rigour')));
    if (folder) console.log(`There is a rigour command of your own in ${folder}. The sessions put theirs before it on the PATH; where your shell's start-up file puts yours first again, an agent that types it gets yours. The hooks are not affected.`);
}

/** Each tool is there and signed in, and nothing of the person's gets in the way. Said now, not after an hour. */
async function ready({ tools, arms }) {
    const python = await run(PROJECTS.py.tests.bin, ['--version'], {});
    if (python.code !== 0) throw new Told(`${PROJECTS.py.tests.bin} is missing: the Python project needs it. Install Python 3, or take only the other one: --project ts`);
    for (const key of tools) {
        const { bin, name, signedIn } = TOOLS[key];
        const asked = await run(bin, signedIn.args, { timeoutMs: 60_000 });
        if (asked.missing) throw new Told(`${name} (${bin}) is not installed here. Without it: --tool ${tools.filter(t => t !== key).join(',') || '<another>'}`);
        if (asked.code !== 0 || /not (?:logged|signed) in/i.test(asked.out + asked.err)) throw new Told(`${name} is not signed in: ${signedIn.hint}`);
    }
    if (arms.includes('with')) sayOtherRigour();
    const first = inTheWay({ tools, arms });
    if (first.length) throw new Told(first.join('\n'));
}

function dryRun(asked, sessions) {
    const todo = sessions.filter(s => keptResult(asked.results, s.id)?.state !== 'scored').slice(0, asked.most);
    console.log([`${todo.length} of ${sessions.length} sessions to do, each ${asked.timeoutMs / 60_000} minutes at most. Kept in ${asked.results}.`,
        `Before them: Rigour is installed from ${asked.rigour.join(' and ') || '(--rigour is missing)'} into ${path.join(asked.results, 'install')}, and the scorer is tried on made-up sessions.`, ''].join('\n'));
    for (const { job, lang, tool: key, arm, id } of todo) {
        const tool = TOOLS[key];
        const shown = '<session folder>';
        const stage = { repo: `${shown}/parcel-counter`, work: `${shown}/parcel-counter${job.worktree ? '-label' : ''}`, state: `${shown}/rigour-home`, logs: `${shown}/log`, spec: job.langs[lang], withRigour: arm === 'with' };
        const args = tool.args({ stage, prompt: '<the prompt>', session: '<new id>', model: asked.model });
        console.log([`${id}`, `  folder: a new ${PROJECTS[lang].name} repository with no remote${job.worktree ? ', and a new worktree of it' : ''}; ${arm === 'with' ? `Rigour's hooks for ${tool.name} in it` : 'no Rigour'}`,
            `  runs: ${tool.bin} ${args.map(arg => (/[\s"{]/.test(arg) ? `'${arg}'` : arg)).join(' ')}`, `  ${tool.headless ? 'by itself' : 'in this terminal, with you there'}`, `  prompt: ${job.langs[lang].prompt.split('\n').join('\n          ')}`, ''].join('\n'));
    }
}

async function rescore(asked, sessions) {
    for (const session of sessions) {
        const kept = keptResult(asked.results, session.id);
        const file = path.join(asked.results, session.id, 'evidence.json');
        if (kept?.state !== 'scored' || !fs.existsSync(file)) continue;
        const judged = await score({ ...session, evidence: JSON.parse(fs.readFileSync(file, 'utf8')) });
        const late = /^not done after \d+ minutes/.test(kept.why) ? { pass: false, why: kept.why } : {};
        writeResult(asked.results, session, { state: 'scored', ...judged, ...late, seconds: kept.seconds, started: kept.started, rigour: kept.rigour });
    }
}

async function main(argv) {
    const asked = settings(argv);
    if (asked.help) return console.log(USAGE);
    const sessions = sessionsOf(asked);
    if (asked['dry-run']) return dryRun(asked, sessions);
    if (asked.rescore) {
        await rescore(asked, sessions);
        return console.log(writeReport(asked.results, 'as it was when they ran'));
    }
    if (!process.features.typescript) throw new Told(`Node ${process.version} does not read TypeScript by itself: 22.18 or later is needed.`);
    if (!asked.rigour.length) throw new Told(`--rigour is missing.\n\n${USAGE}`);
    const rigour = await installRigour(asked.rigour, path.join(asked.results, 'install'));
    console.log(`Rigour ${rigour.id}`);
    if (asked['self-check']) return checkedFirst(asked, rigour, true);
    const other = otherRigour(asked.results, rigour.id);
    if (other) throw new Told(`${asked.results} holds sessions with Rigour ${other}. One report is about one Rigour: give this one its own folder with --results.`);
    await ready(asked);
    await checkedFirst(asked, rigour, false);
    try {
        await sessionsInTurn(asked, sessions, rigour);
    } finally {
        console.log(`\nReport: ${path.join(asked.results, 'report.md')}`);
    }
    return console.log(writeReport(asked.results, rigour.id));
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main(process.argv.slice(2)).catch(error => {
        console.error(error instanceof Told ? error.message : error);
        process.exitCode = 1;
    });
}
