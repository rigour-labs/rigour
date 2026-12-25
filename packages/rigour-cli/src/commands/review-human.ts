/**
 * `rigour review` as a person reads it. It answers "is this worth my time?" in a few seconds:
 * what was reviewed, then the verdict on its own line (things to fix, nothing to fix, or not
 * finished with the one command that finishes it), at most five findings each with where, what
 * and the fix, one quiet line each for what was seen but never blocks, and one next step. The
 * receipt of agent reviews appears only once there are agent reviews to report (or --receipt);
 * on a first run it is all zeros and reads like a list of problems. JSON, CI and the GitHub
 * summary keep their own output (review.ts).
 */
import chalk from 'chalk';
import fs from 'fs';
import path from 'path';
import { findingKey, gateOf, installCommandOf, ruleWhere, needsRuleCheck, TEAM_RULE, typedChecksReason, type QualityReceipt, type ReviewResult } from '@rigour-labs/core';
import { enabledHere } from './personal.js';
import { printReceipt } from './review-receipt.js';

const SHOWN = 5;

export interface HumanContext {
    cwd: string;
    /** What was reviewed: `this branch against main`, `your uncommitted changes`, `the diff`. */
    scope: string;
    commits?: number;
    ms: number;
    receipt: QualityReceipt | null;
    all?: boolean;
    notes?: boolean;
    showReceipt?: boolean;
    /** With nothing to review: what to run instead (the other source). */
    nothingHint?: string;
    /** Lines printed right under the "Rigour reviewed …" header (an incomplete test comparison). */
    afterHeader?: string[];
    /** --reviewer was asked for and no model ran: why (core reviewer.ts). The verdict says so instead of "nothing to fix". */
    reviewerUnavailable?: string;
}

/** The fix for a model review that could not run, in the words a person acts on. */
const CONFIGURE_REVIEWER = 'To configure one: install and sign in to a reviewer CLI (claude, codex or cursor-agent) that review.reviewer.reviewers in rigour.yml names (claude by default), or use an API model (review.reviewer.reviewers: [api] with review.reviewer.api, docs/REVIEWER.md). Without --reviewer, rigour review runs the checks alone.';

/** The verdict line when --reviewer could not run: the review is not finished, whatever the checks found. */
function reviewerUnavailableLines(reason: string, checksFoundNothing: boolean): string[] {
    const noModel = /^no reviewer installed\b|review\.reviewer\.reviewers is empty/.test(reason);
    return [
        chalk.red.bold(noModel ? `✘ The model review did not run: no model is configured here (${reason}).` : `✘ The model review did not run: ${reason}.`),
        ...(checksFoundNothing ? ['  The checks found nothing to fix in what this changed; the review counts as failed until the model review runs.'] : []),
        `  ${noModel ? CONFIGURE_REVIEWER : 'Fix that, then run rigour review --reviewer again, or run rigour review without --reviewer for the checks alone.'}`,
        '',
    ];
}

export function printHuman(result: ReviewResult, context: HumanContext): void {
    if (!result.report) {
        console.log(chalk.green('No changes to review.'));
        if (context.nothingHint) console.log(chalk.dim(context.nothingHint));
        return;
    }
    const files = Object.keys(result.changedLines).length;
    const commits = context.commits ? `${context.commits} commit${context.commits === 1 ? '' : 's'}, ` : '';
    console.log(`\nRigour reviewed ${context.scope}: ${commits}${files} file${files === 1 ? '' : 's'}, ${seconds(context.ms)}.\n`);
    if (context.afterHeader?.length) console.log(context.afterHeader.join('\n') + '\n');

    const unfinished = notFinished(result, context.cwd);
    const shouldFix = testsTurnedOff(result);
    const lessons = pastFixLessons(result);
    if (result.findings.length) printFindings(result, !!context.all);
    if (unfinished) console.log(chalk.yellow.bold(`${result.findings.length ? '⚠ Also not finished' : '⚠ Not finished'}: ${unfinished.why}`) + `\n  ${unfinished.fix}${result.findings.length ? '' : ' Everything else found nothing.'}\n`);
    if (context.reviewerUnavailable !== undefined) console.log(reviewerUnavailableLines(context.reviewerUnavailable, !result.findings.length && !unfinished).join('\n'));
    else if (!unfinished && !result.findings.length) {
        const pending = result.rulesUnplaced || result.rules?.some(needsRuleCheck);
        if (pending) console.log(chalk.yellow('Review incomplete. Must rules were not checked independently.\n'));
        else console.log(chalk.green.bold(shouldFix.length || lessons.length ? '✔ Nothing blocks this change.\n' : '✔ Nothing to fix in what this changed.\n'));
    }

    printRules(result);
    printShouldFix(shouldFix);
    printLessons(lessons);
    printQuietLines(result, !!context.notes);
    const reviewedByAgents = !!context.receipt && (context.receipt.reviewed > 0 || context.receipt.changedSinceReview > 0);
    if (context.receipt && (context.showReceipt || reviewedByAgents)) printReceipt(context.receipt);
    if (!setUp(context.cwd)) {
        console.log(chalk.cyan('Next: rigour setup checks this while your agent works and before every push.'));
        console.log(chalk.cyan('      Nothing goes in your repository.\n'));
    }
}

function printFindings(result: ReviewResult, all: boolean): void {
    const count = result.findings.length;
    console.log(chalk.red.bold(`✘ ${count} thing${count === 1 ? '' : 's'} to fix before this is ready\n`));
    for (const f of all ? result.findings : result.findings.slice(0, SHOWN)) {
        console.log(`  ${chalk.bold(`${f.files?.[0] || '?'}:${f.line ?? '?'}`)}  ${f.title}`);
        if (f.hint) console.log(chalk.cyan(`    → ${f.hint}`));
        console.log(chalk.dim(f.id === TEAM_RULE
            ? `    right to break it here? a person can accept it: rigour dismiss ${findingKey(f)} --reason "…"`
            : `    not a bug? rigour dismiss ${findingKey(f)} --reason "…"`));
    }
    if (!all && count > SHOWN) console.log(chalk.dim(`\n  …and ${count - SHOWN} more: rigour review --all`));
    // A team's rule is not a wrong finding: a person accepts a break of it, line by line.
    console.log(result.findings.every(f => f.id === TEAM_RULE) ? '' : chalk.dim('\n  Wrong? Dismiss it once and it never comes back.\n'));
}

const uncheckedRules = (result: ReviewResult) => (result.rules ?? []).filter(r => r.state === 'not-checked');

/**
 * The team's must rules beyond the broken ones above: those nothing looked at, those that rest on the agent's own word,
 * and those a person accepted a break of. A rule a break would show by its words, with none found, needs no line.
 */
function printRules(result: ReviewResult): void {
    const rules = result.rules ?? [];
    const groups: Array<[string, typeof rules]> = [
        ['Not checked, though this change touches what they are about', uncheckedRules(result)],
        ['The agent that wrote this says so itself; no one else checked', rules.filter(r => r.state === 'agent-says-kept' || r.state === 'agent-says-not-applicable')],
        ['Broken, and accepted by a person', rules.filter(r => r.state === 'overridden')],
    ];
    for (const [title, listed] of groups.filter(([, some]) => some.length)) {
        console.log(chalk.yellow(`Your team's must rules. ${title}: ${listed.length}`));
        for (const r of listed.slice(0, SHOWN)) {
            console.log(chalk.yellow(`    ${ruleWhere(r)}  ${r.text.length > 120 ? `${r.text.slice(0, 119)}…` : r.text}`));
            const said = r.state === 'agent-says-not-applicable' ? `does not apply: ${r.said}` : r.said;
            if (said) console.log(chalk.dim(`      ${r.at ? `${r.at}  ` : ''}${said}`));
        }
        if (listed.length > SHOWN) console.log(chalk.dim(`    …and ${listed.length - SHOWN} more (rigour review --json lists them all)`));
        console.log('');
    }
}

/** Tests the change removed or turned off: points to fix, never blocking (verification-integrity's medium notes). */
function testsTurnedOff(result: ReviewResult): ReviewResult['advisory'] {
    return result.advisory.filter(f => f.id === 'verification-integrity' && f.severity === 'medium');
}

/** Removed or skipped tests are shown by default, not folded into the notes: a change that deletes tests is worth a look. */
function printShouldFix(items: ReviewResult['advisory']): void {
    if (!items.length) return;
    // A line of CI or runner config that turns tests off is a setting, not a test: the count says so when there is one.
    const what = items.some(f => f.details.startsWith('setting ')) ? 'tests or test settings' : `test${items.length === 1 ? '' : 's'}`;
    console.log(chalk.yellow(`Should fix, never blocks: ${items.length} ${what} removed or turned off by this change`));
    for (const f of items.slice(0, SHOWN)) console.log(chalk.yellow(`    ${f.files?.[0] || '?'}:${f.line ?? '?'}  ${f.details}`));
    if (items.length > SHOWN) console.log(chalk.dim(`    …and ${items.length - SHOWN} more (rigour review --json lists them all)`));
    console.log('');
}

/** Advice from rules learned from this repository's own fixes (`rigour learn`): never blocking unless saved with --block. */
function pastFixLessons(result: ReviewResult): ReviewResult['advisory'] {
    return result.advisory.filter(isPastFixLesson);
}

function isPastFixLesson(f: { title: string }): boolean {
    return f.title.startsWith('[learned/');
}

/**
 * A lesson from a past fix is shown by default, not folded into the notes: it names a bug this repository already paid
 * for once, which is the one kind of advice worth a look on every change.
 */
function printLessons(items: ReviewResult['advisory']): void {
    if (!items.length) return;
    console.log(chalk.yellow(`From a past fix here, never blocks: ${items.length} place${items.length === 1 ? '' : 's'} this change may repeat it`));
    for (const f of items.slice(0, SHOWN)) {
        console.log(chalk.yellow(`    ${f.files?.[0] || '?'}:${f.line ?? '?'}  ${f.title}`));
        if (f.hint) console.log(chalk.cyan(`      → ${f.hint}`));
        console.log(chalk.dim(`      not a bug? rigour dismiss ${findingKey(f)} --reason "…"`));
    }
    if (items.length > SHOWN) console.log(chalk.dim(`    …and ${items.length - SHOWN} more (rigour review --json lists them all)`));
    console.log('');
}

/** Findings left out of the verdict, by check, most first (`: ast-analysis 12, file-size 1`), as `checked.preexisting` or `checked.outsideChange` gives them in JSON. */
function leftOutByCheck(counts: Record<string, number> | undefined): string {
    const parts = countsByCheck(new Map(Object.entries(counts ?? {})));
    return parts ? `: ${parts}` : '';
}

/** `ast-analysis 12, file-size 3`: most first, then by name. */
function countsByCheck(byCheck: Map<string, number>): string {
    return [...byCheck].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([check, n]) => `${check} ${n}`).join(', ');
}

/** Findings about a changed file as a whole (no line), by the check that gave them: they fail their check without a row of their own. */
function fileFindingsByCheck(result: ReviewResult): string {
    const byCheck = new Map<string, number>();
    for (const f of result.fileFindings) {
        const check = gateOf(f) ?? f.id;
        byCheck.set(check, (byCheck.get(check) ?? 0) + 1);
    }
    return countsByCheck(byCheck);
}

/**
 * One line each, in plain words, for what was seen and never blocks. With --notes, each list is printed under its own
 * line, so nothing listed sits under a "Not shown" line and reads as the issue it left out.
 */
function printQuietLines(result: ReviewResult, notes: boolean): void {
    const groups: Array<{ line: string; items?: string[] }> = [];
    const item = (f: { files?: string[]; line?: number; title: string }) => `${f.files?.[0] || '?'}:${f.line ?? '?'}  ${f.title}`;
    const otherNotes = result.advisory.filter(item => item.id !== 'verification-integrity' && !isPastFixLesson(item));
    const seen = otherNotes.length + result.fileFindings.length;
    if (seen) groups.push({ line: `Also seen, never blocking: ${seen} note${seen === 1 ? '' : 's'}${notes ? '' : ' (rigour review --notes)'}`, items: otherNotes.map(item) });
    const wholeFile = fileFindingsByCheck(result);
    // The count above includes these: with notes on a line too, say they are part of it.
    if (wholeFile) groups.push({ line: `${otherNotes.length ? 'Of these, about' : 'About'} a changed file as a whole: ${wholeFile}${notes ? ' (listed below)' : ', shown with --notes'}.`, items: result.fileFindings.map(item) });
    if (result.hints.length) groups.push({ line: `To confirm by hand: ${result.hints.length} hint${result.hints.length === 1 ? '' : 's'}${notes ? '' : ' (rigour review --notes)'}`, items: result.hints });
    // Two kinds, each with its own pointer: show_preexisting lists only the first.
    const before = result.preexisting;
    if (before) groups.push({ line: `Not shown: ${before} issue${before === 1 ? '' : 's'} the code already had before this change${leftOutByCheck(result.preexistingByCheck)} (review.show_preexisting: true lists them).` });
    const outside = result.excludedOutsideChangedLines;
    if (outside) groups.push({ line: `Not shown: ${outside} issue${outside === 1 ? '' : 's'} on lines this change did not touch${leftOutByCheck(result.outsideChangeByCheck)}.` });
    if (result.report?.stats?.deep?.skipped) groups.push({ line: `Deep review skipped: ${result.report.stats.deep.skipped}.` });
    if (result.baseUnknown) groups.push({ line: 'Compared with no base: HEAD already holds this diff, so findings on its lines were not checked against the code before it. Pass --base to compare.' });
    if (result.rulesUnplaced) groups.push({ line: `Not matched to this change: ${result.rulesUnplaced} must rule${result.rulesUnplaced === 1 ? '' : 's'} of your team that ${result.rulesUnplaced === 1 ? 'does' : 'do'} not say clearly enough where ${result.rulesUnplaced === 1 ? 'it applies' : 'they apply'} (rigour rules).` });
    if (result.dismissed) groups.push({ line: `Dismissed earlier as not a bug: ${result.dismissed}.` });
    if (result.muted) groups.push({ line: `Muted: ${result.muted} from checks this repository usually dismisses (rigour precision).` });
    let open = false;
    for (const group of groups) {
        console.log(chalk.dim(group.line));
        const listed = notes ? group.items ?? [] : [];
        for (const text of listed) console.log(chalk.dim(`    ${text}`));
        // A blank line closes a list, so the next line is not read as part of it.
        if (listed.length) console.log('');
        open = !listed.length;
    }
    if (result.rulesDropped?.length) {
        console.log(chalk.yellow(`This change takes out or rewords ${result.rulesDropped.length} must rule${result.rulesDropped.length === 1 ? '' : 's'} of your team:`));
        for (const r of result.rulesDropped.slice(0, SHOWN)) console.log(chalk.yellow(`    ${ruleWhere(r)}  ${r.text.length > 120 ? `${r.text.slice(0, 119)}…` : r.text}`));
    }
    if (result.controlFilesChanged.length) console.log(chalk.yellow(`This change edits Rigour's own settings: ${result.controlFilesChanged.join(', ')}`));
    for (const f of result.contextFindings) console.log(chalk.yellow(`Nearby, not in your change: ${f.files?.[0] || '?'}:${f.line ?? '?'} ${f.title}`));
    if (open || result.controlFilesChanged.length || result.contextFindings.length) console.log('');
}

/** Why the review is not a pass although it may have found nothing, and the one step that finishes it. */
function notFinished(result: ReviewResult, cwd: string): { why: string; fix: string } | undefined {
    if (result.deepError) return { why: `the model review did not run (${result.deepError})`, fix: 'Check the model settings (rigour doctor), then rigour review again.' };
    if (result.status !== 'ERROR' || result.gateErrors.length === 0) return undefined;
    if (result.typedError && (!fs.existsSync(path.join(cwd, 'node_modules')) || /not found|cannot find/i.test(result.typedError))) {
        return { why: 'the type checks need your dependencies installed', fix: `Run ${installCommandOf(cwd)}, then rigour review again.` };
    }
    const reason = typedChecksReason(result);
    return { why: `${result.gateErrors.join(', ')} could not run${reason ? ` (${reason})` : ''}`, fix: 'Fix that, then rigour review again.' };
}

/** Rigour already runs here: a personal switch, a committed rigour.yml, or project hooks. */
function setUp(cwd: string): boolean {
    if (enabledHere(cwd) || fs.existsSync(path.join(cwd, 'rigour.yml'))) return true;
    try {
        return /hooks check/.test(fs.readFileSync(path.join(cwd, '.claude', 'settings.json'), 'utf8'));
    } catch {
        return false;
    }
}

function seconds(ms: number): string {
    return ms < 1000 ? 'under a second' : `${Math.round(ms / 1000)} s`;
}
