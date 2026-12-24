/**
 * The notes agents saved (`rigour_remember`) and those the team approved, in the briefing: the few that are about this
 * task, without the next agent having to ask for them. A note is what an agent wrote down, not what a person approved:
 * it is marked `[note]`, dated, and never a rule or a lesson. One a person approved is the team's word: it is marked
 * `[approved]`, comes first, and takes the place of the agent's own copy of it. A note reaches a task by what it names (a file, a folder, an identifier) or, for a
 * goal, by the words it shares with it. One holding a credential is never served, as in recall.
 */
import { scanInputForCredentials } from '../hooks/input-validator.js';
import { savedNotes } from '../memory/store.js';
import { approvedNotes, type ApprovedNote } from '../storage/approved-notes.js';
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

/** Everything a briefing may give: what the team approved, and what agents saved that says something else. */
export interface KeptNotes {
    approved: ApprovedNote[];
    notes: MemoryEntry[];
}

/** Read once per briefing. `said` is what the briefing says already (its lessons): an approved note with the same words is left out. */
export function keptNotes(cwd: string, said: string[] = []): KeptNotes {
    const known = new Set(said.map(plainly));
    const approved = approvedNotes(cwd).filter(note => safeToGive(note) && !known.has(plainly(note.value)));
    const words = new Set(approved.map(note => plainly(note.value)));
    return { approved, notes: savedNotes(cwd).filter(note => safeToGive(note) && !words.has(plainly(note.value))) };
}

const plainly = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** What the team approved about this task, closest first, at most `limit`. */
export function approvedItems({ approved }: KeptNotes, query: NoteQuery, limit: number): BriefingItem[] {
    return closest(approved, query, limit).map(note => ({
        kind: 'approved', text: shortened(note), id: `approved:${note.id}`,
        cite: `${note.key ? `"${note.key}", ` : ''}approved by ${note.team ? 'the team' : 'a person here'} on ${note.timestamp.slice(0, 10)}`,
    }));
}

/** The saved notes about this task, closest first, at most `limit`; none under a key the team has its own word on. */
export function noteItems({ approved, notes }: KeptNotes, query: NoteQuery, limit: number): BriefingItem[] {
    const decided = new Set(approved.map(note => note.key));
    return closest(notes.filter(note => note.scope === 'user' || !decided.has(note.key)), query, limit).map(noteItem);
}

/** The notes about the task, closest first and the newest of equals. */
function closest<T extends Note>(notes: T[], query: NoteQuery, limit: number): T[] {
    if (limit <= 0 || !notes.length) return [];
    const goal = stems(query.goal ?? '');
    const names = new Set((`${query.goal ?? ''}\n${query.written ?? ''}`.match(/[A-Za-z_$][\w$]*/g) ?? []).filter(isSpecific));
    return notes
        .map(note => ({ note, score: closeness(note, goal, names, query.files) }))
        .filter(n => n.score > 0)
        .sort((a, b) => b.score - a.score || (b.note.timestamp ?? '').localeCompare(a.note.timestamp ?? ''))
        .slice(0, limit)
        .map(n => n.note);
}

/**
 * The titles of the saved notes a briefing did not give, in one line: words alone miss a note worded differently from
 * the task ("money_units" for "add a discount to the invoice"), and the agent reading the titles does not. Undefined
 * when there are none left to name. The team's come first, and say so.
 */
export function noteTitlesItem({ approved, notes }: KeptNotes, given: BriefingItem[]): BriefingItem | undefined {
    const ids = new Set(given.map(i => i.id));
    const newest = (a: Note, b: Note) => (b.timestamp ?? '').localeCompare(a.timestamp ?? '');
    const team = approved.filter(n => n.key && !ids.has(`approved:${n.id}`)).sort(newest);
    const rest = [...team.map(n => ({ key: n.key, by: ' (approved)' })), ...notes.filter(n => !ids.has(noteId(n))).sort(newest).map(n => ({ key: n.key, by: '' }))];
    if (!rest.length) return undefined;
    const titles: string[] = [];
    let used = 0;
    for (const note of rest) {
        const title = `\`${note.key.replace(/[\s`]+/g, ' ').trim().slice(0, 40)}\`${note.by}`;
        if ((used += title.length + 2) > TITLES_MAX_CHARS) break;
        titles.push(title);
    }
    const more = rest.length - titles.length;
    return { kind: 'note', text: `${given.length ? 'Other saved notes' : 'Saved notes'}, by title: ${titles.join(', ')}${more ? ` and ${more} more` : ''}. Read one that fits this task with rigour_recall (key).`, cite: team.length ? 'saved by agents, or approved by the team' : 'saved by agents', id: 'note-titles' };
}

type Note = Pick<MemoryEntry, 'key' | 'value' | 'timestamp'>;

/** What an agent may be given: prose, not state an agent saved for itself as JSON, and nothing holding a credential. */
function safeToGive(note: Note): boolean {
    return !/^\s*[[{]/.test(note.value) && scanInputForCredentials(`${note.key}\n${note.value}`).status !== 'blocked';
}

const noteId = (note: MemoryEntry) => `note:${note.scope}:${note.key}`;

/** 0 when the note is not about the task; a file it names counts most, then an identifier, then shared words. */
function closeness(note: Note, goal: Set<string>, names: Set<string>, files: string[]): number {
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

/** The note on one line, cut when it is long: the whole of it is one recall away. */
function shortened(note: Note): string {
    const plain = note.value.replace(/\s+/g, ' ').trim();
    if (plain.length <= NOTE_MAX_CHARS) return plain;
    return `${clipped(plain)} (whole note: rigour_recall, ${note.key ? `key "${note.key}"` : 'with a query'})`;
}

function noteItem(note: MemoryEntry): BriefingItem {
    const saved = /^\d{4}-\d{2}-\d{2}/.exec(note.timestamp ?? '')?.[0];
    const where = note.scope === 'user' ? 'for all your repositories' : 'here';
    return {
        kind: 'note', text: shortened(note),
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
