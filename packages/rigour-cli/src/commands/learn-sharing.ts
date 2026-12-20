/**
 * Where the rules `rigour learn` just saved go, as this checkout actually stands: the advice `rigour learn` ends with.
 */
import { spawnSync } from 'child_process';
import { isTeamSetup, LEARNED_RULES_DIR } from '@rigour-labs/core';

/**
 * What happens to the rules just saved, as this checkout actually stands (the same test `rigour dismiss` makes): a team
 * setup commits them; where git ignores .rigour/ (a personal setup puts it in .git/info/exclude) they run on this
 * machine only until someone adds them on purpose. A team setup's .gitignore from before learned rules were shared
 * leaves them out too, and that is said instead.
 */
export function rulesSharing(cwd: string, file: string): string {
    const ignored = spawnSync('git', ['check-ignore', '-q', '--', file], { cwd }).status === 0;
    if (!ignored) return `Review the rules in ${LEARNED_RULES_DIR}/ and commit them; the semantic-bugs gate runs them.`;
    const here = 'The semantic-bugs gate runs them here, on this machine only:';
    if (isTeamSetup(cwd)) return `${here} this repository's .gitignore leaves ${LEARNED_RULES_DIR}/ out of git. To share them, review them, add !${LEARNED_RULES_DIR}/ to .gitignore (or git add -f ${LEARNED_RULES_DIR}), then commit.`;
    return `${here} git ignores .rigour/ in this repository (a personal setup keeps it out). To share them, review them, then git add -f ${LEARNED_RULES_DIR} and commit, or switch the repository to a team setup (rigour setup --team).`;
}
