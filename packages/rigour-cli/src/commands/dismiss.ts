/**
 * `rigour dismiss <key>`: a person judged a finding not a bug. It is never
 * reported again in this repository (.rigour/dismissed.json for a check's
 * finding, .rigour/dismissed-review-items.json for a reviewer's; in a team
 * setup, commit them to share the judgement with the team and the PR bot; a
 * personal setup keeps .rigour/ out of git, so there it stays on this machine).
 * Only a person dismisses: it asks at a terminal, and refuses an agent's shell (rules-person.ts).
 */
import { spawnSync } from 'child_process';
import path from 'path';
import chalk from 'chalk';
import { decidedByAPerson, overrideAsPerson } from './rules-person.js';
import { DISMISSED_FILE, dismissedKeys, dismissFinding, findingSummary, dismissReviewerFinding, isOpenRule, reportedBreak, reportedCheck, resolveReviewer, REVIEW_DISMISSALS, sharedFile } from '@rigour-labs/core';
import { loadConfig } from './review-config.js';

/** The shortest reason a dismissal keeps: a few words for whoever reads it next, never "ok". */
const MIN_REASON_LENGTH = 5;
const DISMISSING = 'Dismissing a finding';

/** A check's finding has a 16-character key; a reviewer's finding a 10-character id (`rigour review --reviewer` shows both). */
export async function dismissCommand(cwd: string, key: string, options: { reason?: string }): Promise<void> {
    const reason = (options.reason ?? '').trim();
    if (reason.length < MIN_REASON_LENGTH) {
        return fail(`The reason is too short (${reason.length} character${reason.length === 1 ? '' : 's'}; at least ${MIN_REASON_LENGTH}): say in a few words why it is not a bug, e.g. --reason "the input is validated by the caller". It is kept with the dismissal, for whoever reads it next.`);
    }
    // A broken rule of the team is not a wrong finding: a person accepts it, at a terminal of their own.
    const broken = reportedBreak(cwd, key);
    if (broken) {
        const refused = await overrideAsPerson(cwd, broken, reason);
        return refused ? fail(refused) : undefined;
    }
    if (/^[0-9a-f]{10}$/.test(key)) {
        // The AI reviewer found a must rule broken: the same decision as accepting a break, by another route.
        const refused = await decidedByAPerson(await isOpenRule(cwd, key) ? 'Accepting a broken rule' : DISMISSING, `Is the reviewer's finding ${key} not a bug: "${reason}"?`, 'dismiss');
        if (refused) return fail(refused);
        const { item, error } = await dismissReviewerFinding(cwd, key, reason, resolveReviewer(await loadConfig(cwd, {})).dismissals);
        if (error) return fail(error);
        console.log(chalk.green(`✔ Dismissed the reviewer's finding ${key}: ${findingSummary(item!.issue)}`));
        console.log(chalk.dim(`  It, or the same finding re-worded on ${item!.file ?? 'that file'}, never blocks again, and the next judges are told. ${sharing(cwd, REVIEW_DISMISSALS)}`));
        return;
    }
    if (!/^[0-9a-f]{16}$/.test(key)) return fail(`Not a finding key: ${key} (16 hex characters for a check's finding, 10 for a reviewer's, shown with each).`);
    // Only a key Rigour reported here (or one already dismissed): a typo or a made-up key would otherwise be recorded
    // as a judgement on a finding nobody saw.
    if (!reportedCheck(cwd, key) && !dismissedKeys(cwd).has(key)) {
        return fail(`No finding with key ${key} has been reported in this repository. Copy the key from what \`rigour review\` printed here; a key from a pull request comment counts once \`rigour review --base <branch>\` reports that finding in this checkout.`);
    }
    const refused = await decidedByAPerson(DISMISSING, `${reportedCheck(cwd, key) ?? 'A finding'} (${key}) is not a bug here: "${reason}"?`, 'dismiss');
    if (refused) return fail(refused);
    if (!dismissFinding(cwd, key, reason)) return fail(`Could not dismiss ${key}: this checkout is not a repository of the Rigour profile in use (see \`rigour profile which\`).`);
    console.log(chalk.green(`✔ Dismissed ${key}.`) + chalk.dim(` ${sharing(cwd, DISMISSED_FILE)}`));
}

/**
 * How the dismissal reaches the team, as this checkout actually stands: a team setup commits the file; a personal one
 * puts .rigour/ in .git/info/exclude, so there it stays on this machine unless the person adds it on purpose.
 */
function sharing(cwd: string, file: string): string {
    const ignored = spawnSync('git', ['check-ignore', '-q', '--', file], { cwd }).status === 0;
    const kept = sharedFile(cwd, file);
    if (kept !== path.join(cwd, file)) return `Kept on this machine, for every worktree of this repository: ${kept}.`;
    if (!ignored) return `Commit ${file} so it stays quiet for everyone.`;
    return `Kept on this machine: git ignores .rigour/ here (a personal setup keeps it out of the repository). To share it anyway: git add -f ${file}, then commit.`;
}

function fail(message: string): void {
    console.error(chalk.red(message));
    process.exitCode = 1;
}
