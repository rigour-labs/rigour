/**
 * `rigour plan`: the plan a person approved for a branch. An agent proposes one, asks for what it lacks, lists what it
 * added and checks itself; approving, adding directly and ending are a person's, asked for at their terminal.
 */
import chalk from 'chalk';
import { Command } from 'commander';
import fs from 'fs';
import path from 'path';
import {
    account, allowFiles, approvePlan, askForFiles, behaviourLine, endPlan, finishPlan, listBehaviours, planDiff, planInForce, planLines, planMarkdown, planPlace, planRecord, planText, previewPlan, proposePlan, realPathTo, someOf,
    type PlanHere, type Question,
} from '@rigour-labs/core';
import { decider } from './git-identity.js';
import { loadHookConfig } from './hooks-stop.js';
import { reportOnly } from './report-only.js';
import { notAPerson, typed } from './rules-person.js';

const CHECK_MS = 300_000;

function fail(message: string): void {
    console.error(chalk.red(message));
    process.exitCode = 1;
}

/** A file, or what is piped in for `-`; undefined, said, when it cannot be read. */
function textOf(from: string, given: string): string | undefined {
    try {
        return fs.readFileSync(given === '-' ? 0 : path.resolve(from, given), 'utf8');
    } catch {
        fail(given === '-' ? 'Nothing came in on stdin.' : `${given} cannot be read.`);
        return undefined;
    }
}

function inForce(cwd: string): PlanHere | undefined {
    const here = planInForce(cwd);
    if (!here) fail('No approved plan is in force on this branch. rigour plan propose <file> asks a person for one.');
    return here;
}

const softHere = (top: string): Promise<boolean> => loadHookConfig(top).then(config => reportOnly(top, config), () => false);

/** How the person gets to answer a question an agent has just put to them. The code stays out of what the agent reads. */
function waitingFor(question: Question): string[] {
    return [
        'Waiting for the person\'s yes. In Claude Code, ask them now with AskUserQuestion, in exactly these words, with the options Yes and No:',
        `  ${question.ask}`,
        'Elsewhere they answer in this chat with the code Rigour shows them, in Studio (rigour studio), or in their own terminal (rigour answer).',
    ];
}

async function propose(cwd: string, file: string): Promise<void> {
    const text = textOf(cwd, file);
    if (text === undefined) return;
    const top = planPlace(cwd)?.top;
    const put = proposePlan(cwd, text, top ? await softHere(top) : false);
    if ('refused' in put) return fail(put.refused);
    console.log(['What Rigour read in the plan:', ...planLines(put.content).map(line => `  ${line}`), '', ...waitingFor(put.question)].join('\n'));
}

async function set(cwd: string, file: string): Promise<void> {
    const refused = notAPerson('Approving a plan');
    if (refused) return fail(refused);
    const text = textOf(cwd, file);
    if (text === undefined) return;
    const read = previewPlan(cwd, text);
    if ('refused' in read) return fail(read.refused);
    console.log(planLines(read.content).join('\n'));
    if (!await typed(`\nKeep the work on ${read.branch} to this plan?`, 'yes')) return fail('Not approved.');
    const approved = approvePlan(cwd, text, { by: decider(read.top), via: 'terminal', soft: await softHere(read.top) });
    console.log(chalk.green('✔ ') + (approved?.tell.join('\n') ?? ''));
}

async function add(cwd: string, files: string[], why: string | undefined): Promise<void> {
    const here = inForce(cwd);
    if (!here) return;
    const at = (file: string) => { const full = path.resolve(cwd, file); return path.join(realPathTo(path.dirname(full)), path.basename(full)); };
    const named = files.map(file => path.relative(realPathTo(here.top), at(file)).split(path.sep).join('/'));
    if (named.some(file => !file || file.startsWith('..'))) return fail('Name the files or folders of this repository it needs, not all of it.');
    if (notAPerson('Adding to a plan')) {
        if (!why) return fail('Say why the plan needs them: --why "<reason>". The person reads it.');
        const question = askForFiles(here, named, why);
        if (!question) return fail(`The person already said no to ${someOf(named)} under this plan.`);
        return console.log(waitingFor(question).join('\n'));
    }
    if (!await typed(`Let the AI also change ${someOf(named)} on ${here.branch}?`, 'yes')) return fail('Not added.');
    allowFiles(here, named, { by: decider(here.top), via: 'terminal' }, why);
    console.log(chalk.green(`✔ ${someOf(named)} is part of the plan now.`));
}

/** Records the agent's list, then says what in the change it does not account for. */
function behaviours(cwd: string, file: string | undefined): void {
    const here = inForce(cwd);
    if (!here) return;
    if (file) {
        const text = textOf(cwd, file);
        if (text === undefined) return;
        let given: unknown;
        try {
            given = JSON.parse(text);
        } catch (error) {
            return fail(`That is not JSON: ${error instanceof Error ? error.message : String(error)}`);
        }
        const { wrong } = listBehaviours(here, given);
        for (const line of wrong) fail(line);
    }
    const now = planInForce(cwd) ?? here;
    const diff = planDiff(now);
    for (const b of now.plan.behaviours) console.log(`- ${behaviourLine(b)}`);
    const missing = diff ? account(now, diff).missing : [];
    if (missing.length) console.log(['', 'New in the change and not on the list. Give each a line, or take it out:', ...missing.map(s => `- ${s.file}:${s.line} ${s.kind}${s.within ? ` in ${s.within}` : ''}: ${s.code.slice(0, 140)}`)].join('\n'));
    else console.log(now.plan.behaviours.length ? '\nThe list accounts for everything new Rigour sees in the change.' : 'No new behaviour in the change so far.');
}

async function check(cwd: string): Promise<void> {
    const here = inForce(cwd);
    if (!here) return;
    const done = await finishPlan(cwd, { proofMs: CHECK_MS, again: true, byPerson: !notAPerson('Running tests unconfined') });
    if (!done) return console.log('Nothing has changed since the plan was approved.');
    console.log(planText(planRecord(cwd)!));
    if (done.hold.length) process.exitCode = 1;
}

async function end(cwd: string): Promise<void> {
    const here = inForce(cwd);
    if (!here) return;
    const refused = notAPerson('Ending a plan');
    if (refused) return fail(refused);
    if (!await typed(`End the plan "${here.plan.content.goal}" on ${here.branch}? Nothing holds the AI to it after that.`, 'end')) return fail('Still in force.');
    endPlan(here, `ended by ${decider(here.top)}`);
    console.log(chalk.green('✔ Ended.'));
}

function show(cwd: string, options: { json?: boolean; markdown?: boolean }): void {
    const plan = planRecord(cwd);
    if (options.json) return console.log(JSON.stringify(plan ?? null, null, 2));
    if (!plan) return console.log('No plan was approved on this branch.');
    console.log(options.markdown ? planMarkdown(plan) : planText(plan));
}

const LIST_HELP = `
Each entry, in a file or on stdin (-):
  [{"behaviour": "a busy queue is skipped",          what the code does now, in one sentence
    "step": 1,                                       a step of the plan, or "extra" when none asks for it: the person decides
    "where": "src/job.ts:41",                        the line that does it, or a list of them
    "test": "src/job.test.ts::skips when busy",      passes with the change and fails without it
    "unchanged": "src/job.test.ts::sends every job"  for a rule: ordinary work, passing with and without it
  }]
Without a file it prints the list, and what is new in the change that the list does not account for.
`;

export function createPlanCommand(): Command {
    const plan = new Command('plan').description('The plan a person approved for this branch: what the AI may change, what it added, and what is proven');
    plan.command('show', { isDefault: true }).description('The plan in force, what was added to it, its behaviours and proofs').option('--json', 'As JSON').option('--markdown', 'For a pull request\'s description')
        .action((options: { json?: boolean; markdown?: boolean }) => show(process.cwd(), options));
    plan.command('propose <file>').description('Ask the person to approve a plan written in Markdown (- reads stdin). It holds nothing until they say yes').action((file: string) => propose(process.cwd(), file));
    plan.command('set <file>').description('Approve a plan yourself, at a terminal').action((file: string) => set(process.cwd(), file));
    plan.command('add <files...>').description('Ask the person to let more files into the plan, all of them in one question').option('--why <reason>', 'Why the plan cannot be done without them')
        .action((files: string[], options: { why?: string }) => add(process.cwd(), files, options.why));
    plan.command('behaviours [file]').alias('behaviors').description('List what the change makes the code do that it did not do before, each with its test').addHelpText('after', LIST_HELP).action((file?: string) => behaviours(process.cwd(), file));
    plan.command('check').description('Check the round now: files, behaviours, and each test with and without the change').action(() => check(process.cwd()));
    plan.command('end').description('End the plan, at a terminal: nothing holds the AI to it after that').action(() => end(process.cwd()));
    return plan;
}
