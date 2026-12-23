/**
 * The notes agents saved (`rigour_remember`), in the briefing: the few that are about this task, without the next agent
 * having to ask for them. A note is what an agent wrote down, not what a person approved: it is marked `[note]`, dated,
 * and never a rule or a lesson. A note reaches a task by what it names (a file, a folder, an identifier) or, for a
 * goal, by the words it shares with it. One holding a credential is never served, as in recall.
 */
import { scanInputForCredentials } from '../hooks/input-validator.js';
import { savedNotes } from '../memory/store.js';
import { memoryText, type MemoryEntry } from '../memory/recall.js';
import { isSpecific } from '../review-learning/lessons.js';
import { sharedCount, stems } from './words.js';
import type { BriefingItem } from './briefing.js';

/** A note is served at most this long, cut at a sentence or a word; the whole note is one `rigour_recall` away. */
const NOTE_MAX_CHARS = 240;
/** The titles of the other notes together, at most: a line, not a list. */
const TITLES_MAX_CHARS = 240;
/** A goal and a note are about the same thing when they share this many words... */
const SHARED_WORDS = 2;
/** ...and those are this share of the shorter one's words: a long prompt shares two words with anything. */
const SHARED_PART = 0.2;

export interface NoteQuery {
    /** The task's words, when known: a goal, never a default branch's name. */
    goal?: string;
    files: string[];
    /** The code about to be written, when known: its names reach a note that names them. */
    written?: string;
}

/** The saved notes about this task, closest first, at most `limit`. */
export function noteItems(cwd: string, query: NoteQuery, limit: number): BriefingItem[] {
    if (limit <= 0) return [];
    const goal = stems(query.goal ?? '');
    const names = new Set((`${query.goal ?? ''}\n${query.written ?? ''}`.match(/[A-Za-z_$][\w$]*/g) ?? []).filter(isSpecific));
    return readable(cwd)
        .map(note => ({ note, score: closeness(note, goal, names, query.files) }))
        .filter(n => n.score > 0)
        .sort((a, b) => b.score - a.score || (b.note.timestamp ?? '').localeCompare(a.note.timestamp ?? ''))
        .slice(0, limit)
        .map(n => noteItem(n.note));
}

/**
 * The titles of the saved notes a briefing did not give, in one line: words alone miss a note worded differently from
 * the task ("money_units" for "add a discount to the invoice"), and the agent reading the titles does not. Undefined
 * when there are none left to name.
 */
export function noteTitlesItem(cwd: string, given: BriefingItem[]): BriefingItem | undefined {
    const ids = new Set(given.map(i => i.id));
    const rest = readable(cwd).filter(n => !ids.has(noteId(n))).sort((a, b) => (b.timestamp ?? '').localeCompare(a.timestamp ?? ''));
    if (!rest.length) return undefined;
    const titles: string[] = [];
    let used = 0;
    for (const note of rest) {
        const title = `\`${note.key.replace(/[\s`]+/g, ' ').trim().slice(0, 40)}\``;
        if ((used += title.length + 2) > TITLES_MAX_CHARS) break;
        titles.push(title);
    }
    const more = rest.length - titles.length;
    return { kind: 'note', text: `${given.length ? 'Other saved notes' : 'Saved notes'}, by title: ${titles.join(', ')}${more ? ` and ${more} more` : ''}. Read one that fits this task with rigour_recall (key).`, cite: 'saved by agents', id: 'note-titles' };
}

/** The notes an agent may be given: prose, not state an agent saved for itself as JSON, and none holding a credential. */
function readable(cwd: string): MemoryEntry[] {
    return savedNotes(cwd).filter(note => !/^\s*[[{]/.test(note.value) && scanInputForCredentials(`${note.key}\n${note.value}`).status !== 'blocked');
}

const noteId = (note: MemoryEntry) => `note:${note.scope}:${note.key}`;

/** 0 when the note is not about the task; a file it names counts most, then an identifier, then shared words. */
function closeness(note: MemoryEntry, goal: Set<string>, names: Set<string>, files: string[]): number {
    const text = `${note.key} ${note.value}`;
    const named = files.some(file => namesFile(text, file)) ? 4 : 0;
    const symbols = [...new Set(note.value.match(/[A-Za-z_$][\w$]*/g) ?? [])].filter(s => names.has(s)).length;
    const words = stems(memoryText(note));
    const shared = sharedCount(words, goal);
    const about = shared >= SHARED_WORDS && shared / Math.min(words.size, goal.size) >= SHARED_PART ? shared : 0;
    return named + 3 * symbols + about;
}

/** Whether a text names a file: its path, its own name (`retry.ts`), or a folder it is in, written as a path (`src/jobs/`). */
function namesFile(text: string, file: string): boolean {
    const paths = text.match(/[\w@.-]*[/.][\w@./-]*\w\/?/g) ?? [];
    const base = file.slice(file.lastIndexOf('/') + 1);
    return paths.some(raw => {
        const p = raw.replace(/^\.?\//, '').replace(/\.$/, '');
        if (p === file || (p === base && base.includes('.')) || (p.includes('/') && file.endsWith(`/${p}`))) return true;
        return p.includes('/') && file.startsWith(p.endsWith('/') ? p : `${p}/`);
    });
}

function noteItem(note: MemoryEntry): BriefingItem {
    const plain = note.value.replace(/\s+/g, ' ').trim();
    const cut = plain.length > NOTE_MAX_CHARS;
    const text = cut ? `${clipped(plain)} (whole note: rigour_recall, key "${note.key}")` : plain;
    const saved = /^\d{4}-\d{2}-\d{2}/.exec(note.timestamp ?? '')?.[0];
    const where = note.scope === 'user' ? 'for all your repositories' : 'here';
    return {
        kind: 'note', text,
        cite: `"${note.key}", saved by an agent ${where}${saved ? ` on ${saved}` : ''}`,
        id: noteId(note),
    };
}

/** Whole sentences while they fit, else words. */
function clipped(text: string): string {
    const head = text.slice(0, NOTE_MAX_CHARS);
    const sentence = Math.max(head.lastIndexOf('. '), head.lastIndexOf('! '), head.lastIndexOf('? '));
    return sentence > NOTE_MAX_CHARS / 2 ? head.slice(0, sentence + 1) : `${head.slice(0, Math.max(head.lastIndexOf(' '), 40))}…`;
}
