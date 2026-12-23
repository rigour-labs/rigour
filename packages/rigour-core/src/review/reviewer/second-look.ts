/**
 * The second look (off by default; review.reviewer.second_look): without a panel, nothing tests whether a finding that
 * quotes real code is also right. One more run gets only the findings that would block, and tries to disprove each. A
 * judge from another vendor makes it when one is listed and installed, since a judge tends to agree with itself; else a
 * fresh run of the same judge does.
 *
 * It can only take a block away, and only on evidence: a finding stops blocking when the run refutes it with code that is
 * in the checkout where it says. It is then disputed (shown, never dropped). A confirmation, "unsure", no answer, a
 * failed run or a cap that leaves no run changes nothing: the finding blocks as it did.
 */
import { createHash } from 'crypto';
import { DISPUTED_BEFORE, runPanel, type PanelInput, type PanelItem } from './panel.js';
import { examination, type ExaminedItem } from './prompt.js';
import type { OpenItem } from './verdict.js';

export interface SecondLookInput extends Pick<PanelInput, 'previousDisputed' | 'touched' | 'maxItems' | 'evidenced' | 'capped'> {
    /** The judge that reviewed, and the one that looks again: another vendor's, or the same one. */
    judge: string;
    by: string;
    /** The findings that would block. */
    items: OpenItem[];
    ask: (items: OpenItem[]) => ReturnType<PanelInput['ask']>;
}

export interface SecondLook {
    /** The findings as the panel's accounting takes them: confirmed ones block, disputed ones are shown. */
    decided: PanelItem[];
    /** The run was asked and said nothing usable about any of them: it failed, or its answer could not be read. */
    silent: boolean;
    /** For the record: the findings a run was asked about, those it disproved, and why it was not asked about the rest. */
    record: { asked: number; disproved: number; /** The judge that looked, when it is not the one that reviewed. */ by?: string; notAsked?: string };
}

export async function secondLook({ judge, by, items, ask, ...rest }: SecondLookInput): Promise<SecondLook> {
    const looker = `${by} second look`;
    let silent = false;
    const answered = await runPanel({
        ...rest, judges: [judge, looker], items: [items, []],
        ask: async (_, asked) => {
            const answers = await ask(asked);
            silent = !Array.isArray(answers) || answers.length === 0;
            return answers;
        },
    });
    const decided = answered.map((d): PanelItem => {
        const disproved = d.calls[looker] === 'refute' || d.note === DISPUTED_BEFORE;
        return { ...d, judges: [d.item.reviewer ?? judge], status: disproved ? 'disputed' : 'confirmed' };
    });
    const asked = decided.filter(d => d.cross?.length);
    const notAsked = decided.find(d => !d.cross?.length && d.note && d.note !== DISPUTED_BEFORE)?.note;
    return { decided, silent, record: { asked: asked.length, disproved: asked.filter(d => d.status === 'disputed').length, ...(by !== judge ? { by } : {}), ...(notAsked ? { notAsked } : {}) } };
}

/** What the second look is asked: one run on the findings that would block, told to try to disprove each. */
export function secondLookPrompt(repoRoot: string, head: string, diffFile: string, items: ExaminedItem[]): string {
    return `A review of the branch at ${head} in ${repoRoot} raised the items below, and each one stops the
merge. You did not write that review. Try to disprove each one against the code, read-only: open the
file, follow the callers and callees, and look for what would make it wrong: a guard before it, a
caller that never passes that input, a constraint or a type that rules it out, code the review
misread. The diff is at ${diffFile}.

For each item answer "refute" only when the code shows the problem cannot happen as described, or
"confirm" when you followed it and it does. A problem that is unlikely, small or old is not refuted.
${examination(items)}`;
}

/** In the verdict's keys only with the second look on: what it asks, so a verdict decided by an older question is reviewed again. The number is raised by hand when who looks changes. */
export const SECOND_LOOK_KEY = `second_look 2 ${createHash('sha256').update(secondLookPrompt('<repo>', '<head>', '<d>', [])).digest('hex').slice(0, 12)}`;
