/**
 * The brief on one edit, before it is written: a name the edit takes away that is nowhere else in this repository and that
 * another repository uses, or one it brings in that another repository already has. Only then: an edit that only stands
 * beside a shared name is told nothing.
 */
import { checkoutOf, checkoutTop } from '../utils/local-state.js';
import { isTrial, namesOnLine, readsNames, type NameOnLine } from './names.js';
import { endsOf, type End } from './search.js';
import { defaultRef } from './feature.js';
import { checkedOutAt, siblingsOf } from './siblings.js';

/** An agent waits for this before each edit that changes a shared-looking name. */
const EDIT_MS = 1500;
/** The most names one edit is told about. */
const MAX_NAMES = 3;

/** What the brief on this edit says, '' when it reaches nothing. `file` as the repository names it; `known`: names told already. */
export async function nameBesideEdit(cwd: string, file: string, before: string, after: string, known: ReadonlySet<string>): Promise<{ text: string; names: string[] }> {
    const none = { text: '', names: [] };
    if (!readsNames(file) || isTrial(file)) return none;
    const [old, now] = [namesIn(file, before), namesIn(file, after)];
    const gone = [...old.values()].filter(n => !now.has(n.name) && !known.has(n.name));
    const come = [...now.values()].filter(n => n.sure && !old.has(n.name) && !known.has(n.name));
    if (!gone.length && !come.length) return none;
    const top = checkoutTop(cwd) ?? cwd;
    const branch = checkoutOf(top)?.branch;
    const siblings = siblingsOf(top, branch);
    if (!siblings.length) return none;
    const names = [...gone, ...come].map(n => n.name);
    const [here, ...there] = await Promise.all([endsOf({ dir: top }, names, EDIT_MS), ...siblings.map(s => {
        const at = branch ? checkedOutAt(s.dir, branch) : undefined;
        return endsOf(at ? { dir: at } : { dir: s.dir, ref: defaultRef(s.dir) ?? 'HEAD' }, names, EDIT_MS);
    })]);
    if (!here) return none;
    const lines: string[] = [];
    const told: string[] = [];
    for (const n of [...gone, ...come]) {
        const standing = (here.get(n.name) ?? []).filter(e => !e.trial);
        const own = standing.filter(e => e.file !== file).length > 0 || (gone.includes(n) && standing.length > linesWith(file, before, n.name));
        const ends = there.flatMap((found, i) => bestOf(found?.get(n.name), n).map(e => `${siblings[i].repo}/${e.file}:${e.line}`));
        // In several repositories it is the organization's vocabulary; elsewhere in this one, the edit does not end or begin it.
        if (own || !ends.length || ends.length > 3 || lines.length >= MAX_NAMES) continue;
        told.push(n.name);
        lines.push(gone.includes(n) ? `\`${n.name}\`, which this edit takes out, is used in ${ends.join(', ')}` : `\`${n.name}\`, new here, is already used in ${ends.join(', ')}: match it there`);
    }
    return { text: lines.length ? `Rigour, on this edit of ${file}: it reaches another repository. ${lines.join('. ')}.` : '', names: told };
}

const linesWith = (file: string, text: string, name: string): number => text.split('\n').filter(line => namesOnLine(file, line).some(n => n.name === name)).length;

function namesIn(file: string, text: string): Map<string, NameOnLine> {
    return new Map(text.split('\n').flatMap(line => namesOnLine(file, line)).map(n => [n.name, n]));
}

function bestOf(ends: End[] | undefined, n: NameOnLine): End[] {
    const real = (ends ?? []).filter(e => !e.trial && (n.sure || e.sure));
    return real.sort((a, b) => Number(b.sure) - Number(a.sure) || a.text.length - b.text.length).slice(0, 1);
}
