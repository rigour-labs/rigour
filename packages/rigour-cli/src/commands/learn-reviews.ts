/**
 * `rigour learn-reviews`: learn from the review comments this repository's
 * developers acted on, so agents get those lessons before the next PR.
 *
 * Reads GitHub (merged PRs, review comments and review bodies) read-only, with
 * GH_TOKEN, else GITHUB_TOKEN, else the gh token of the account named by
 * review.github_account or RIGOUR_GITHUB_ACCOUNT, else the gh CLI's active account. Lessons are written to
 * .rigour/review-lessons.json in this clone and go nowhere else.
 */
import { execFileSync } from 'child_process';
import chalk from 'chalk';
import path from 'path';
import { decider } from './git-identity.js';
import { decidedByAPerson } from './rules-person.js';
import { acceptSuggestedText, correctionOf, lessonPrs, wordCorrection, rewordLesson, scopeLesson, filesNamed, reachNamed, branchBase, decideCompiledCheck, decideLesson, defaultExec, exportLessons, proposeCompiledChecks, readCompiledChecks, suspension, type CompiledCheck, githubReader, learnFromReviews, type LearnFromReviewsResult, lessonsPath, pendingDecision, raisedAgain, quietBotCandidate, readLessons, type LessonEvidence, type ReviewLesson, ruleWriterFor, sharedBotWarning, sharedTrustedBots, ConfigSchema, type Config } from '@rigour-labs/core';
import { loadConfig } from './review-config.js';
import { DEFAULT_BOT_LOGIN } from './review-post.js';

export interface LearnReviewsOptions {
    since?: string;
    until?: string;
    limit?: string;
    promote?: string;
    reject?: string;
    notARule?: string;
    takeBack?: string;
    why?: string;
    list?: boolean;
    /** With --list: also list candidates only review bots raised (hidden by default, and counted). */
    includeBots?: boolean;
    /** Write the team's lessons to this file, for a review on GitHub; `own`: without the team database's. */
    export?: string;
    own?: boolean;
    json?: boolean;
    /** Rewrite each new point as the rule behind it with the team's reviewer CLI (memory, never training). */
    rules?: boolean;
    pr?: string;
    /** Propose a deterministic check for every verified lesson a template fits, and list the compiled checks. */
    compile?: boolean;
    /** A person's decision on a compiled check: it runs (approve) or stops (withdraw). */
    approveCheck?: string;
    withdrawCheck?: string;
    /** A person takes the corrected wording a newer version suggested for a lesson they decided, or, with `as`, says it in their own words. */
    useWording?: string;
    /** Without `useWording`: an agent's wording (`as`) of a person's correction to its work, put to the person as a question. */
    word?: string;
    as?: string;
    /** A person sets how far a lesson reaches (`to`: file, folder or repo, or a folder or glob they name). */
    scope?: string;
    to?: string;
}

export async function learnReviewsCommand(cwd: string, options: LearnReviewsOptions): Promise<void> {
    const refused = await undecided(cwd, options);
    if (refused) {
        console.error(chalk.red(refused));
        process.exitCode = 1;
        return;
    }
    if (options.promote) return decide(cwd, options.promote, 'accepted', options.why);
    if (options.reject) return decide(cwd, options.reject, 'rejected', options.why);
    if (options.notARule) return decide(cwd, options.notARule, 'not-a-rule', options.why);
    if (options.takeBack) return decide(cwd, options.takeBack, 'took-back', options.why);
    if (options.word) return word(cwd, options.word, options.as);
    if (options.list) return list(cwd, options.json, options.includeBots);
    if (options.export) return exportTo(cwd, options.export, options.own);
    if (options.useWording) return useWording(cwd, options.useWording, options.as);
    if (options.scope) return scope(cwd, options.scope, options.to, options.why);
    if (options.compile) return compile(cwd, options.json);
    if (options.approveCheck) return decideCheck(cwd, options.approveCheck, 'active');
    if (options.withdrawCheck) return decideCheck(cwd, options.withdrawCheck, 'withdrawn');
    try {
        const config = await teamConfig(cwd);
        for (const login of sharedTrustedBots(config.review?.trusted_bots)) console.error(chalk.yellow(sharedBotWarning(login)));
        const writeRules = options.rules ? await ruleWriterFor(cwd, config, defaultExec, line => console.error(chalk.yellow(line))) : undefined;
        if (options.rules && !writeRules) throw new Error('--rules needs a reviewer CLI (claude, codex or cursor-agent) installed, as named in review.reviewer.reviewers.');
        const result = await learnFromReviews(cwd, {
            ...await reader(cwd, config.review?.github_account ?? process.env.RIGOUR_GITHUB_ACCOUNT), repo: originRepo(cwd), since: options.since, until: options.until,
            limit: options.limit ? Number(options.limit) : undefined, mainRef: branchBase(cwd)?.mainRef, writeRules, ...(options.pr ? { pr: Number(options.pr) } : {}), apiUrl: process.env.GITHUB_API_URL,
            trustedBots: config.review?.trusted_bots ?? [], botLogin: process.env.RIGOUR_BOT_LOGIN?.trim() || DEFAULT_BOT_LOGIN,
        });
        if (options.json) return void console.log(JSON.stringify(result, null, 2));
        console.log(chalk.green(`✔ ${options.pr ? `PR #${options.pr}` : `${result.prs} merged PR(s)`}: ${result.candidates.person + result.candidates.bot} new candidate point(s) (${result.candidates.person} under people's logins, ${result.candidates.bot} from review bots${result.candidates.trusted ? `, ${result.candidates.trusted} of them trusted` : ''}), ${skippedCount(result.skipped)} skipped: not a request${skippedWhy(result.skipped)}; ${result.actedOn} of ${result.comments} review comment(s) acted on before the merge (recorded, not evidence).`));
        const p = result.promoted;
        console.log(`  Lessons on evidence: ${result.verified} (outcome ${p.outcome}, a person's edit of agent work ${p.correction}, a person's decision ${p.person}, raised again and kept by a person ${p.recurrence}${p.legacy ? `, from before evidence ${p.legacy}` : ''}); ${result.heldBack} held back by counter-evidence; ${result.rejected} rejected.`);
        if (result.raisedAgain) console.log(`  ${result.raisedAgain} candidate(s) people raised on several pull requests wait for a person to decide (--list, then --promote <id>).`);
        const replied = repliesLine(result.replies);
        if (replied) console.log(replied);
        if (result.rules !== undefined) console.log(`  ${result.rules} written as rules, ${result.notRules} judged no rule (every judgement in .rigour/review-rules-log.jsonl).`);
        console.log(chalk.dim(`  Lessons: ${path.relative(cwd, lessonsPath(cwd)) || lessonsPath(cwd)} (local). Review them with \`rigour learn-reviews --list\`.`));
    } catch (error) {
        console.error(chalk.red(error instanceof Error ? error.message : String(error)));
        process.exitCode = 1;
    }
}

/** The options that settle something for the team, and what each does, for the person who types it. */
const DECISIONS: Array<[keyof LearnReviewsOptions, string]> = [
    ['promote', 'Make this a lesson every agent is told'], ['reject', 'Settle that this team decided against it'], ['notARule', 'Drop it as a one-off, not a rule'],
    ['takeBack', 'Take back the last decision on it'], ['useWording', 'Change its wording'], ['scope', 'Change how far it reaches'],
    ['approveCheck', 'Run this check on every review'], ['withdrawCheck', 'Stop running this check'],
];

/** Why a decision asked for is not taken: an agent asks, no one is at a terminal, or they did not type it. Undefined when none was asked for, or a person took it. */
async function undecided(cwd: string, options: LearnReviewsOptions): Promise<string | undefined> {
    const [option, what] = DECISIONS.find(([name]) => options[name]) ?? [];
    if (!option || !what) return undefined;
    const id = String(options[option]);
    const words = option === 'useWording' && options.as ? `\n  to: ${options.as}` : '';
    const about = readLessons(cwd).find(l => l.id === id)?.text ?? readCompiledChecks(cwd).find(c => c.id === id)?.message ?? id;
    return decidedByAPerson('Deciding on a lesson', `${what}?\n  ${about}${words}`, 'yes');
}

/** What people replied to Rigour's own comments, new this run; undefined when nobody did. */
function repliesLine(r: LearnFromReviewsResult['replies']): string | undefined {
    if (!r || !Object.values(r).some(n => n > 0)) return undefined;
    const parts = [
        `${r.overruled} finding(s) overruled with a reason`, `${r.approved} approved by someone with write access`,
        ...(r.held ? [`${r.held} approved and waiting for a person to decide (--list)`] : []),
        ...(r.withdrawn ? [`${r.withdrawn} withdrawn: edited or deleted since`] : []),
        ...(r.unchecked ? [`${r.unchecked} approval(s) not counted: GitHub did not say what access the person has`] : []),
    ];
    return `  Replies to Rigour's comments: ${parts.join('; ')}.`;
}

/** The token and who it reads as, for learnFromReviews. */
async function reader(cwd: string, account: string | undefined): Promise<{ token: string; readAs: string }> {
    const { token, as } = await githubReader(cwd, account, defaultExec);
    return { token, readAs: as };
}

/** Points that asked for nothing, in all. */
function skippedCount(skipped: Record<string, number | undefined>): number {
    return Object.values(skipped).reduce<number>((n, k) => n + (k ?? 0), 0);
}

/** Why they were skipped, when any were: ` (describes the change 4, review tool status 3)`. */
function skippedWhy(skipped: Record<string, number | undefined>): string {
    const parts = Object.entries(skipped).filter(([, n]) => n).sort((a, b) => b[1]! - a[1]!).map(([why, n]) => `${why} ${n}`);
    return parts.length ? ` (${parts.join(', ')})` : '';
}

/** The agent's part in a correction: its wording. Only the person's yes makes it a lesson. */
function word(cwd: string, key: string, wording = ''): void {
    try {
        console.log(wordCorrection(cwd, key, wording) ? 'The person will be asked whether this is the rule they meant.' : 'The person has answered this one already: nothing changes.');
    } catch (error) {
        console.error(chalk.red(error instanceof Error ? error.message : String(error)));
        process.exitCode = 1;
    }
}

function exportTo(cwd: string, file: string, own?: boolean): void {
    const done = exportLessons(cwd, file, { own });
    console.log(chalk.green(`✔ Wrote ${done.lessons} review lesson(s), ${done.verified} verified, to ${file}${done.own ? ' (without the team database)' : ''}.`));
}

function list(cwd: string, json?: boolean, includeBots?: boolean): void {
    const all = readLessons(cwd);
    if (json) return void console.log(JSON.stringify(all, null, 2));
    const lessons = includeBots ? all : all.filter(l => !quietBotCandidate(l));
    for (const l of lessons) printLesson(l);
    const hidden = all.length - lessons.length;
    if (hidden) console.log(chalk.dim(`${hidden} candidate(s) from review bots, hidden: --include-bots lists them.`));
    else if (all.length === 0) console.log('No review lessons yet. Run `rigour learn-reviews`.');
}

/** How far a lesson a person scoped reaches, in a few words. */
function reachOf(l: ReviewLesson): string {
    const files = filesNamed(l);
    if (files !== undefined) return files || 'a folder this checkout does not have';
    return l.scope === 'repo' ? 'every change' : 'its folder';
}

function printLesson(l: ReviewLesson): void {
    const label = { verified: chalk.green('lesson   '), candidate: chalk.yellow('candidate'), rejected: chalk.red('rejected '), dropped: chalk.dim('not a rule') };
    const from = lessonPrs(l).map(pr => `#${pr}`).join(', ') || correctionOf(l) || (l.habit ? 'a habit of the team' : 'no pull request');
    const by = chalk.dim(`${l.promotedBy ? ` [${l.promotedBy}]` : ''}${l.scope ? ` [${reachOf(l)}]` : ''}`);
    console.log(`${label[l.state]} ${chalk.dim(l.id)} ${l.file || l.habit?.files || '(no file)'}: ${l.text}${by} ${chalk.dim(`(${from})`)}`);
    const pending = pendingDecision(l);
    if (pending) console.log(chalk.yellow(`          ${pendingReason(pending, l)}`));
    else if (raisedAgain(l)) console.log(chalk.yellow(`          ${raisedAgain(l)}: if it is how your team works, --promote ${l.id}`));
    if (l.suggestedText) console.log(chalk.cyan(`          corrected wording (${l.suggestedWhy ?? 'reworded'}): ${l.suggestedText}`) + chalk.dim(`  take it: rigour learn-reviews --use-wording ${l.id}`));
}

/** Why a candidate waits on a person, in the words Studio's chip uses. */
function pendingReason(e: LessonEvidence, lesson: ReviewLesson): string {
    if (e.kind === 'overruled' || e.kind === 'reply-approved') return overruledReason(e, lesson);
    if (e.kind === 'lines') return `a later fix changed its lines: ${e.detail ?? ''}`.trim();
    if (e.kind === 'reclassified') return `back to candidate: ${e.detail ?? ''}`;
    return e.detail ?? 'taken back';
}

/** A reply in a pull request thread that waits on a person: whose, their words, and what to do with it. */
function overruledReason(e: LessonEvidence, lesson: ReviewLesson): string {
    const said = `${e.author} ${e.kind === 'overruled' ? 'overruled it' : 'approved overruling it'} on #${e.pr}: "${e.detail ?? ''}"`;
    if (lesson.state === 'verified') return `people keep overruling it, look at it again (--promote ${lesson.id} keeps it, --reject ${lesson.id} drops it). Last, ${said}`;
    return `Rigour's own finding; ${said}. If they are right: --reject ${lesson.id}`;
}

/** Proposes checks for the verified lessons a template fits, then lists every compiled check and its state. */
function compile(cwd: string, json?: boolean): void {
    const proposed = proposeCompiledChecks(cwd);
    const checks = readCompiledChecks(cwd);
    if (json) return void console.log(JSON.stringify({ proposed: proposed.map(c => c.id), checks }, null, 2));
    const label = { proposed: chalk.yellow('proposed '), active: chalk.green('active   '), withdrawn: chalk.dim('withdrawn') };
    const lessons = new Map(readLessons(cwd).map(l => [l.id, l]));
    for (const c of checks) {
        const suspended = suspension(c, lessons);
        console.log(`${suspended ? chalk.red('suspended') : label[c.state]} ${chalk.dim(c.id)} ${c.files}: ${c.kind === 'forbid' ? `no \`${c.symbol}\`` : `\`${c.symbol}\` needs \`${c.with}\``} (${c.message})`);
        if (suspended) console.log(chalk.dim(`          ${suspended}`));
        if (c.state === 'proposed' && c.backtest) console.log(chalk.dim(`          ${backtestLine(c.backtest)}`));
    }
    if (checks.length === 0) console.log('No verified lesson fits a check yet: a lesson compiles when it names its file and its symbols in backticks and says never, avoid, instead of, always or must.');
    else if (proposed.length) console.log(`\n${proposed.length} new proposal(s). A proposed check runs only once a person approves it: rigour learn-reviews --approve-check <id>`);
}

/** What the history says about a proposed check: counts, and a rate only from RATE_MIN. */
function backtestLine(b: NonNullable<CompiledCheck['backtest']>): string {
    const share = (s: { fired: number; n: number; rate: number | null }) => `${s.fired} of ${s.n}${s.rate === null ? '' : ` (${Math.round(s.rate * 100)}%)`}`;
    return `fires on ${share(b.repeating)} merged pull request(s) a review found the lesson repeating in; on ${share(b.other)} other merged change(s) to its files`;
}

function decideCheck(cwd: string, id: string, state: 'active' | 'withdrawn'): void {
    try {
        decideCheckOrThrow(cwd, id, state);
    } catch (error) {
        console.error(chalk.red((error as Error).message));
        process.exitCode = 1;
    }
}

/** Who decides, or undefined after saying why not (exit code 1): a decision always carries who made it. */
function deciderOrExit(cwd: string): string | undefined {
    try {
        return decider(cwd);
    } catch (e: any) {
        console.error(chalk.red(e.message));
        process.exitCode = 1;
        return undefined;
    }
}

function decideCheckOrThrow(cwd: string, id: string, state: 'active' | 'withdrawn'): void {
    // Who decided is committed with the check: a decision with no one to name is refused, never recorded empty.
    const by = deciderOrExit(cwd);
    if (!by) return;
    const check = decideCompiledCheck(cwd, id, state, by);
    if (!check) {
        console.error(chalk.red(`No compiled check ${id}.`));
        process.exitCode = 1;
        return;
    }
    console.log(state === 'active' ? chalk.green(`✔ Runs from now on (a note unless gates.compiled_lessons.block): ${check.message}`) : chalk.yellow(`✔ Taken back: ${check.message}`));
}

/** A person sets how far a lesson reaches: its file, its folder, the files they name, or every change (a repository standard). */
function scope(cwd: string, id: string, to: string | undefined, why?: string): void {
    const by = deciderOrExit(cwd);
    if (!by) return;
    let lesson;
    try {
        lesson = scopeLesson(cwd, id, reachNamed(cwd, to), by, why);
    } catch (e: any) {
        console.error(chalk.red(e.message));
        process.exitCode = 1;
        return;
    }
    if (!lesson) {
        console.error(chalk.red(`No lesson ${id}.`));
        process.exitCode = 1;
        return;
    }
    const reach = filesNamed(lesson) ? `changes to ${filesNamed(lesson)}` : to === 'repo' ? 'every change, as a team standard' : to === 'folder' ? `every change in ${path.posix.dirname(lesson.file)}/` : lesson.file ? `changes to ${lesson.file}` : 'changes its words are about';
    console.log(chalk.green(`✔ Reaches ${reach}${lesson.state === 'verified' ? '' : ' once it is a lesson (it is a candidate now)'}: ${lesson.text}`));
}

/** A person takes the suggested wording of a lesson they decided, or says any lesson in their own words; the old wording is kept as evidence. */
function useWording(cwd: string, id: string, words?: string): void {
    const by = deciderOrExit(cwd);
    if (!by) return;
    let lesson;
    try {
        lesson = words === undefined ? acceptSuggestedText(cwd, id, by) : rewordLesson(cwd, id, words, by);
    } catch (e: any) {
        console.error(chalk.red(e.message));
        process.exitCode = 1;
        return;
    }
    if (!lesson) {
        console.error(chalk.red(words === undefined ? `No lesson ${id} with a suggested wording. To say it in your own words: --use-wording ${id} --as "…"` : `No lesson ${id}.`));
        process.exitCode = 1;
        return;
    }
    console.log(chalk.green(`✔ Now reads: ${lesson.text}`) + (lesson.state === 'candidate' ? chalk.dim(`  It is a candidate still: --promote ${lesson.id} makes it a lesson.`) : ''));
}

/** A person's decision, kept as evidence with who made it (their git email) and why. */
/** What each decision tells the person it did. */
const DECIDED: Record<'accepted' | 'rejected' | 'not-a-rule' | 'took-back', (text: string) => string> = {
    accepted: text => chalk.green(`✔ A lesson now: ${text}`),
    rejected: text => chalk.yellow(`✔ Rejected: ${text}. The judges are told this team decided against it.`),
    'not-a-rule': text => chalk.dim(`✔ Not a rule (a one-off for that pull request): ${text}. Never served, and the judges are told nothing.`),
    'took-back': text => chalk.yellow(`✔ Taken back, a candidate again: ${text}. The earlier decision is kept in its history.`),
};

function decide(cwd: string, id: string, decision: 'accepted' | 'rejected' | 'not-a-rule' | 'took-back', why?: string): void {
    const by = deciderOrExit(cwd);
    if (!by) return;
    let lesson;
    try {
        lesson = decideLesson(cwd, id, decision, by, why);
    } catch (e: any) {
        console.error(chalk.red(e.message));
        process.exitCode = 1;
        return;
    }
    if (!lesson) {
        console.error(chalk.red(`No lesson ${id}.`));
        process.exitCode = 1;
        return;
    }
    console.log(DECIDED[decision](lesson.text));
}

/** The repository's rigour.yml, or the defaults when it cannot be read (no rigour.yml is the defaults already). */
async function teamConfig(cwd: string): Promise<Config> {
    try {
        return await loadConfig(cwd, {});
    } catch {
        return ConfigSchema.parse({});
    }
}

/** owner/name from the origin remote (https or ssh, any host alias). */
export function originRepo(cwd: string): string {
    const url = execFileSync('git', ['remote', 'get-url', 'origin'], { cwd, encoding: 'utf8' }).trim();
    const match = /[:/]([^/:]+)\/([^/]+?)(?:\.git)?$/.exec(url);
    if (!match) throw new Error(`Cannot read owner/name from the origin remote: ${url}`);
    return `${match[1]}/${match[2]}`;
}
