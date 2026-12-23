/**
 * The second look (off by default; review.reviewer.second_look): without a panel, nothing tests whether a finding that
 * quotes real code is also right. One more run gets only the findings that would block, and tries to disprove each.
 *
 * It can only take a block away, and only on evidence: a finding stops blocking when the run refutes it with code that is
 * in the checkout where it says. It is then disputed (shown, never dropped). A confirmation, "unsure", no answer, a
 * failed run or a cap that leaves no run changes nothing: the finding blocks as it did.
 */
import { DISPUTED_BEFORE, runPanel, type PanelInput, type PanelItem } from './panel.js';
import type { OpenItem } from './verdict.js';

export interface SecondLookInput extends Pick<PanelInput, 'previousDisputed' | 'touched' | 'maxItems' | 'evidenced' | 'capped'> {
    /** The judge whose fresh run looks again. */
    judge: string;
    /** The findings that would block. */
    items: OpenItem[];
    ask: (items: OpenItem[]) => ReturnType<PanelInput['ask']>;
}

export interface SecondLook {
    /** The findings as the panel's accounting takes them: confirmed ones block, disputed ones are shown. */
    decided: PanelItem[];
    /** For the record: the findings a run was asked about, those it disproved, and why it was not asked about the rest. */
    record: { asked: number; disproved: number; notAsked?: string };
}

export async function secondLook({ judge, items, ask, ...rest }: SecondLookInput): Promise<SecondLook> {
    const looker = `${judge} second look`;
    const answered = await runPanel({ ...rest, judges: [judge, looker], items: [items, []], ask: (_, asked) => ask(asked) });
    const decided = answered.map((d): PanelItem => {
        const disproved = d.calls[looker] === 'refute' || d.note === DISPUTED_BEFORE;
        return { ...d, judges: [d.item.reviewer ?? judge], status: disproved ? 'disputed' : 'confirmed' };
    });
    const asked = decided.filter(d => d.cross?.length);
    const notAsked = decided.find(d => !d.cross?.length && d.note && d.note !== DISPUTED_BEFORE)?.note;
    return { decided, record: { asked: asked.length, disproved: asked.filter(d => d.status === 'disputed').length, ...(notAsked ? { notAsked } : {}) } };
}
