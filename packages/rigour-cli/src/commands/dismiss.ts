/**
 * `rigour dismiss <key>`: a person judged a finding not a bug. It is never
 * reported again in this repository (.rigour/dismissed.json for a check's
 * finding, .rigour/dismissed-review-items.json for a reviewer's; commit them to
 * share the judgement with the team and the PR bot). Agents are not offered
 * this: dismissing is a human decision.
 */
import chalk from 'chalk';
import { DISMISSED_FILE, dismissedKeys, dismissFinding, findingSummary, dismissReviewerFinding, reportedCheck, resolveReviewer, REVIEW_DISMISSALS } from '@rigour-labs/core';
import { loadConfig } from './review-config.js';

/** The shortest reason a dismissal keeps: a few words for whoever reads it next, never "ok". */
export const MIN_REASON_LENGTH = 5;

/** A check's finding has a 16-character key; a reviewer's finding a 10-character id (`rigour review --reviewer` shows both). */
export async function dismissCommand(cwd: string, key: string, options: { reason?: string }): Promise<void> {
    const reason = (options.reason ?? '').trim();
    if (reason.length < MIN_REASON_LENGTH) {
        return fail(`The reason is too short (${reason.length} character${reason.length === 1 ? '' : 's'}; at least ${MIN_REASON_LENGTH}): say in a few words why it is not a bug, e.g. --reason "the input is validated by the caller". It is kept with the dismissal, for whoever reads it next.`);
    }
    if (/^[0-9a-f]{10}$/.test(key)) {
        const { item, error } = await dismissReviewerFinding(cwd, key, reason, resolveReviewer(await loadConfig(cwd, {})).dismissals);
        if (error) return fail(error);
        console.log(chalk.green(`✔ Dismissed the reviewer's finding ${key}: ${findingSummary(item!.issue)}`));
        console.log(chalk.dim(`  It, or the same finding re-worded on ${item!.file ?? 'that file'}, never blocks again, and the next judges are told. Commit ${REVIEW_DISMISSALS} to share it.`));
        return;
    }
    if (!/^[0-9a-f]{16}$/.test(key)) return fail(`Not a finding key: ${key} (16 hex characters for a check's finding, 10 for a reviewer's, shown with each).`);
    // Only a key Rigour reported here (or one already dismissed): a typo or a made-up key would otherwise be recorded
    // as a judgement on a finding nobody saw.
    if (!reportedCheck(cwd, key) && !dismissedKeys(cwd).has(key)) {
        return fail(`No finding with key ${key} has been reported in this repository. Copy the key from what \`rigour review\` printed here; a key from a pull request comment counts once \`rigour review --base <branch>\` reports that finding in this checkout.`);
    }
    if (!dismissFinding(cwd, key, reason)) return fail(`Could not dismiss ${key}: this checkout is not a repository of the Rigour profile in use (see \`rigour profile which\`).`);
    console.log(chalk.green(`✔ Dismissed ${key}. Commit ${DISMISSED_FILE} so it stays quiet for everyone.`));
}

function fail(message: string): void {
    console.error(chalk.red(message));
    process.exitCode = 1;
}
