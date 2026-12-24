/** The shared-looking names a change takes away, edits or brings in, each with where it stood (names.ts). */
import { isGeneratedSource } from '../review/generated-files.js';
import { diffPath } from '../review/verification-diff.js';
import { wordsOf } from './common-words.js';
import { isMigration, isTrial, methodsOn, namesDropped, namesOnLine, opensSecret, readsNames, type NameOnLine } from './names.js';

export interface ChangedName {
    name: string;
    sure: boolean;
    /** Only ever a table's column, or a table: how SQL names it in this change. */
    as?: NameOnLine['as'];
    /** Its line in the file as the change leaves it; for a name taken away, where that line was. */
    file: string;
    line: number;
    text: string;
    /** Every place the change's added lines have it, as `file:line`. */
    places: Set<string>;
    /** On a line the change took away, on one it added, or both: the line was edited and the name kept. Neither: it only stands beside the change. */
    removed: boolean;
    added: boolean;
    /** The new name in the place of this one, when the change says so or one like it took the line. */
    to?: string;
}

interface Line { line: number; text: string }
interface Hunk { file: string; removed: Line[]; added: Line[]; beside: Line[] }

/** Every shared-looking name the change's lines hold or stand beside, outside tests and generated files, one entry a name. */
export function changedNames(diff: string): ChangedName[] {
    const names = new Map<string, ChangedName>();
    const put = ({ name, sure, as }: NameOnLine, side: 'removed' | 'added' | 'beside', file: string, { line, text }: Line, to?: string) => {
        const known = names.get(name);
        if (!known) {
            names.set(name, { name, sure, file, line, text, places: new Set(side === 'added' ? [`${file}:${line}`] : []), removed: side === 'removed', added: side === 'added', ...(as ? { as } : {}), ...(to ? { to } : {}) });
            return;
        }
        if (known.as !== as) known.as = [known.as, as].find(a => a !== 'column');
        if (side === 'added') known.places.add(`${file}:${line}`);
        // Where it stands now is where to look, not where it stood; a sure place says more than an unsure one.
        if ((side === 'added' && !known.added) || (side === 'removed' && !known.added && !known.removed) || (side !== 'beside' && sure && !known.sure && known.added === (side === 'added'))) Object.assign(known, { file, line, text });
        known.sure ||= sure;
        if (side !== 'beside') known[side] = true;
        if (to) known.to ??= to;
    };
    const hunks = withoutMoves(hunksOf(diff));
    const methods = new Set(hunks.flatMap(h => [...h.removed, ...h.added, ...h.beside].flatMap(l => methodsOn(h.file, l.text))));
    for (const hunk of hunks) {
        // An old migration taken out took no name with it.
        const before = (isMigration(hunk.file) ? [] : hunk.removed).flatMap(l => namesOnLine(hunk.file, l.text).map(n => ({ ...n, at: { line: l.line, text: l.text.trim() } })));
        const after = hunk.added.flatMap(l => namesOnLine(hunk.file, l.text).map(n => ({ ...n, at: { line: l.line, text: l.text.trim() } })));
        const dropped = hunk.added.flatMap(l => namesDropped(l.text).map(d => ({ ...d, at: { line: l.line, text: l.text.trim() } })));
        const constants = constantsIn(hunk.added);
        const gone = before.filter(b => !after.some(a => a.name === b.name));
        const fresh = after.filter(a => !before.some(b => b.name === a.name) && !dropped.some(d => d.name === a.name));
        for (const b of before) if (!(gone.includes(b) && constants.has(plain(b.name)))) put(b, 'removed', hunk.file, b.at, gone.includes(b) ? renamedTo(b.name, fresh.map(f => f.name)) : undefined);
        for (const a of after) if (!dropped.some(d => d.name === a.name)) put(a, 'added', hunk.file, a.at);
        for (const l of hunk.beside) for (const n of namesOnLine(hunk.file, l.text)) put(n, 'beside', hunk.file, { line: l.line, text: l.text.trim() });
        for (const d of dropped) put({ ...d, sure: true }, 'removed', hunk.file, d.at, d.to);
    }
    return [...names.values()].filter(n => !methods.has(n.name));
}

const plain = (name: string): string => name.replace(/[^A-Za-z0-9]/g, '').toLowerCase();

/** What the new lines call things: a name in quotes that became a constant of the same words (`NEL_TYPE` for `nel.type`) is still there. */
const constantsIn = (lines: Line[]): Set<string> => new Set(lines.flatMap(l => l.text.match(/\b[A-Z][A-Z0-9_]{3,}\b/g) ?? []).map(plain));

/** The hunks without the lines that only moved or were indented again: what they name is as it was. */
function withoutMoves(hunks: Hunk[]): Hunk[] {
    const [gone, come] = (['removed', 'added'] as const).map(side => new Set(hunks.flatMap(h => h[side].map(l => l.text.trim()))));
    return hunks.map(h => ({ ...h, removed: h.removed.filter(l => !come.has(l.text.trim())), added: h.added.filter(l => !gone.has(l.text.trim())) }));
}

/** The one new name of a hunk that shares most of its words with `name`: what it was probably renamed to. */
function renamedTo(name: string, fresh: string[]): string | undefined {
    const words = wordsOf(name);
    const scored = [...new Set(fresh)].map(to => {
        const other = wordsOf(to);
        const shared = words.filter(w => other.includes(w)).length;
        return { to, score: shared / Math.max(words.length, other.length) };
    }).filter(s => s.score >= 0.5).sort((a, b) => b.score - a.score);
    return scored.length && scored[0].score > (scored[1]?.score ?? 0) ? scored[0].to : undefined;
}

/** The diff's hunks with their line numbers, a deleted file's under the name it had. */
function hunksOf(diff: string): Hunk[] {
    const hunks: Hunk[] = [];
    let old = '', file = '', hunk: Hunk | undefined, oldLeft = 0, newLeft = 0, newLine = 0;
    // The line above on either side: under a secret's key a line is its value, and is read as empty.
    let [aboveOld, aboveNew] = ['', ''];
    const under = (above: string, text: string) => (opensSecret(above) ? '' : text);
    for (const line of diff.split('\n')) {
        if (oldLeft > 0 || newLeft > 0) {
            if (line.startsWith('\\')) continue;
            if (line.startsWith('-')) {
                hunk?.removed.push({ line: newLine, text: under(aboveOld, line.slice(1)) });
                aboveOld = line;
                oldLeft--;
            } else if (line.startsWith('+')) {
                hunk?.added.push({ line: newLine++, text: under(aboveNew, line.slice(1)) });
                aboveNew = line;
                newLeft--;
            } else {
                hunk?.beside.push({ line: newLine++, text: under(aboveNew, line.slice(1)) });
                aboveOld = aboveNew = line;
                oldLeft--;
                newLeft--;
            }
        } else if (line.startsWith('--- ')) {
            old = diffPath(line.slice(4), 'a/');
        } else if (line.startsWith('+++ ')) {
            file = diffPath(line.slice(4), 'b/') || old;
        } else {
            const at = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
            if (!at) continue;
            aboveOld = aboveNew = '';
            [oldLeft, newLine, newLeft] = [Number(at[1] ?? 1), Number(at[2]), Number(at[3] ?? 1)];
            hunk = readsNames(file) && !isTrial(file) && !isGeneratedSource(file, '') ? { file, removed: [], added: [], beside: [] } : undefined;
            if (hunk) hunks.push(hunk);
        }
    }
    return hunks;
}
