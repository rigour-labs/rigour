/**
 * The habits people showed by asking: a reviewer writes "use the design system's Button here" on two pull requests, or
 * two people each write it once. From the second time it is worth one question. Told apart with care and no model: two
 * asks are one only when they are about the same thing and want the same of it; words in common alone say nothing.
 */
import crypto from 'crypto';
import { sharedCount, stems } from '../brief/words.js';
import { isSpecific, type LessonEvidence, type ReviewLesson } from '../review-learning/lessons.js';
import { notARequest } from '../review-learning/requests.js';
import { compare } from './tally.js';
import type { AskedOnce, Habit } from './types.js';

/** One time a person asked for something: a review comment, or a correction of what an agent wrote. */
export interface Ask extends AskedOnce {
    source: 'review' | 'correction';
    /** The session it came up in, when no pull request says so. */
    session?: string;
    /** When, as an ISO date: the oldest ask words the habit. */
    at?: string;
}

/** Two asks in plain words are one when they share this many words... */
const SHARED_WORDS = 3;
/** ...which are this much of the shorter one... */
const SHARED_OF_SHORTER = 0.6;
/** ...and this much of all the words of both. */
const SHARED_OF_ALL = 0.4;
/** Naming the same code, they need this much of the shorter one's words. */
const SHARED_WITH_CODE = 0.5;
/** Words that open an ask without saying what it is about. */
const OPENS = new Set(['avoid', 'consider', 'ensur', 'prefer', 'could', 'mayb', 'nit', 'stop', 'try', 'don', 'think']);
const NEGATIVE = /\b(?:don'?t|do not|not|never|avoid|stop|instead of|rather than|no longer|remove|drop|without)\s+(?:\w+ing\s+|use\s+|the\s+|a\s+|an\s+)*[`'"]?([A-Za-z_$@][\w$./@-]*)/gi;

/** The subject of an ask, as it is compared: its words, the code it names, and what it says not to do (by the word's stem). */
interface Subject { ask: Ask; words: Set<string>; code: Set<string>; unwanted: Map<string, string>; swap?: { from: Set<string>; to: Set<string> } }

/**
 * The asks a team made more than once: in two pull requests or sessions, or by two people. `settled` are the texts a
 * person already decided on (a lesson, a written rule): an ask that says the same is left out.
 */
export function repeatedAsks(asks: Ask[], settled: string[] = []): Habit[] {
    const decided = settled.map(text => subjectOf({ text, author: '', source: 'review' }));
    const ordered = asks.filter(ask => ask.source === 'correction' || !notARequest(ask.text, 'inline'))
        .sort((a, b) => compare(a.at ?? '', b.at ?? '') || (a.pr ?? 0) - (b.pr ?? 0) || compare(a.comment ?? '', b.comment ?? '') || compare(a.text, b.text)).map(subjectOf);
    const groups: Subject[][] = [];
    for (const subject of ordered) {
        // Alike to every ask in the group, not to one of them: a chain of near matches would end far from where it began.
        const group = groups.find(g => g.every(other => sameAsk(other, subject)));
        if (group) group.push(subject);
        else groups.push([subject]);
    }
    return groups.filter(group => isRepeated(group) && !decided.some(d => group.some(s => sameAsk(d, s)))).map(habitFrom);
}

function subjectOf(ask: Ask): Subject {
    const names = (text: string) => new Set([...text.matchAll(/`([^`\n]+)`/g)].flatMap(m => m[1].match(/[A-Za-z_$@][\w$./@-]*/g) ?? [])
        .concat((text.replace(/`[^`]*`/g, ' ').match(/[A-Za-z_$][\w$]*/g) ?? []).filter(name => /[a-z][A-Z]|\w_\w/.test(name))).map(name => name.toLowerCase()));
    const swap = ask.source === 'correction' ? swapOf(ask.text) : undefined;
    return { ask, words: stems(ask.text), code: names(ask.text), unwanted: new Map([...ask.text.matchAll(NEGATIVE)].map(m => [[...stems(m[1])].join(' ') || m[1].toLowerCase(), m[1].toLowerCase()])), ...(swap ? { swap } : {}) };
}

/** What a correction's diff took out and put in: the names on its `-` lines alone, and on its `+` lines alone. */
function swapOf(text: string): Subject['swap'] {
    const on = (sign: string) => new Set(text.split('\n').filter(line => line.startsWith(sign) && !line.startsWith(sign.repeat(3)))
        .flatMap(line => line.slice(1).replace(/(['"`])(?:\\.|(?!\1).)*\1/g, ' ').match(/[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*/g) ?? []));
    const [before, after] = [on('-'), on('+')];
    if (!before.size && !after.size) return undefined;
    return { from: new Set([...before].filter(name => !after.has(name) && tellsMuch(name))), to: new Set([...after].filter(name => !before.has(name) && tellsMuch(name))) };
}

/** A name that says which thing is meant: `console.log`, `loadUser`; never `data` or `id`. */
const tellsMuch = (name: string): boolean => name.includes('.') || isSpecific(name);

const aboutWhat = ({ words }: Subject): string => [...words].find(word => !OPENS.has(word)) ?? '';

const meet = (a: Set<string>, b: Set<string>): boolean => [...a].some(item => b.has(item));

/** What each asks for comes first in it: "add an index…" and "add a test…" share every other word. */
const sameOpening = (a: Subject, b: Subject): boolean => b.words.has(aboutWhat(a)) && a.words.has(aboutWhat(b));
/** One names all the code the other does. */
const sameCode = (a: Subject, b: Subject): boolean => sharedCount(a.code, b.code) >= Math.min(a.code.size, b.code.size);

/** Whether two asks are about the same thing and want the same of it. */
function sameAsk(a: Subject, b: Subject): boolean {
    if (a.swap || b.swap) return !!a.swap && !!b.swap && meet(a.swap.from, b.swap.from) && meet(a.swap.to, b.swap.to);
    // One says to use what the other says not to.
    if (against(a, b) || against(b, a) || !sameOpening(a, b)) return false;
    const shared = sharedCount(a.words, b.words);
    const ofShorter = shared / Math.max(1, Math.min(a.words.size, b.words.size));
    if (a.code.size && b.code.size) return sameCode(a, b) && ofShorter >= SHARED_WITH_CODE && (shared >= SHARED_WORDS || shared === Math.max(a.words.size, b.words.size));
    return shared >= SHARED_WORDS && ofShorter >= SHARED_OF_SHORTER && shared / (a.words.size + b.words.size - shared) >= SHARED_OF_ALL;
}

/** Whether `a` says not to do what `b` asks for. */
const against = (a: Subject, b: Subject): boolean => [...a.unwanted].some(([stem, name]) => !b.unwanted.has(stem) && (b.code.has(name) || meet(stems(name), b.words)));

/** An ask that says neither is no second time. */
const occasionOf = ({ pr, session }: Ask): string => (pr ? `#${pr}` : session ?? '');
const occasions = (group: Subject[]): number => new Set(group.map(s => occasionOf(s.ask))).size;
const people = (group: Subject[]): number => new Set(group.map(s => s.ask.author.toLowerCase())).size;
const isRepeated = (group: Subject[]): boolean => occasions(group) > 1 || people(group) > 1;

function habitFrom(group: Subject[]): Habit {
    const asks = group.map(({ ask: { text, author, pr, comment, file } }): AskedOnce => ({ text, author, ...(pr ? { pr } : {}), ...(comment ? { comment } : {}), ...(file ? { file } : {}) }));
    const [first] = group;
    const corrected = first.ask.source === 'correction';
    const text = first.swap ? swapText(group) : sentence(first.ask.text);
    const [times, by] = [occasions(group), people(group)];
    const where = times > 1 ? `in ${times} ${group.every(s => s.ask.pr) ? 'pull requests' : 'sessions'}` : 'once each';
    const key = first.swap ? [first.swap.from, first.swap.to].map(side => [...side].sort().join(' ')).join(' > ') : [...first.words].sort().join(' ');
    return {
        key: `asked:${crypto.createHash('sha256').update(key).digest('hex').slice(0, 12)}`,
        about: `asked-${crypto.createHash('sha256').update(key).digest('hex').slice(0, 12)}`,
        text,
        scope: scopeOf(group.flatMap(s => (s.ask.file ? [s.ask.file] : []))),
        source: corrected ? 'corrections' : 'reviews',
        question: `${by === 1 ? group[0].ask.author || 'One person' : `${by} people`} ${corrected ? 'corrected this' : 'asked for this'} ${where}: "${text}" Is that how your team wants it?`,
        evidence: { times, people: by, asks },
    };
}

/** "Write `logger.info`, not `console.log`.", from the names every correction of the group took out and put in. */
function swapText(group: Subject[]): string {
    const all = (side: 'from' | 'to') => [...group[0].swap![side]].filter(name => group.every(s => s.swap![side].has(name))).sort().slice(0, 2).map(name => `\`${name}\``);
    const [from, to] = [all('from'), all('to')];
    return from.length && to.length ? `Write ${to.join(' and ')}, not ${from.join(' and ')}.` : sentence(group[0].ask.text);
}

const sentence = (text: string): string => {
    const plain = text.replace(/\s+/g, ' ').trim();
    return /[.!?]$/.test(plain) ? plain : `${plain}.`;
};

/** The folder all of the asks' files are in, or the whole repository. */
function scopeOf(files: string[]): string {
    const folders = files.map(file => file.split('/').slice(0, -1));
    const shared: string[] = [];
    for (let i = 0; folders.length && folders.every(f => f[i] !== undefined && f[i] === folders[0][i]); i++) shared.push(folders[0][i]);
    return shared.length ? `${shared.join('/')}/**/*` : '**/*';
}

/** A review bot's point is no person's ask. */
const isAPersonsPoint = (e: LessonEvidence): boolean => (e.kind ?? 'point') === 'point' && e.source !== 'bot';

/**
 * The stored lessons as asks, each review comment and correction its own; and, as `settled`, the texts of the lessons a
 * person or the evidence decided. A correction holds no session, so the day it was made on stands for one.
 */
export function asksOf(lessons: ReviewLesson[]): { asks: Ask[]; settled: string[] } {
    const open = lessons.filter(l => (l.state === 'candidate' || (l.state === 'verified' && l.promotedBy === 'correction')) && !l.evidence.some(e => e.kind === 'norule'));
    return {
        asks: open.flatMap(lesson => lesson.evidence.filter(e => e.kind === 'correction' || (lesson.state === 'candidate' && isAPersonsPoint(e))).map(e => askOf(lesson, e))),
        settled: lessons.filter(l => l.state !== 'candidate' && !open.includes(l)).map(l => l.text),
    };
}

function askOf(lesson: ReviewLesson, e: LessonEvidence): Ask {
    const at = e.postedAt ?? e.at;
    return {
        text: e.said ?? e.text ?? lesson.text, author: e.author, comment: e.comment, source: e.kind === 'correction' ? 'correction' : 'review',
        ...(e.pr ? { pr: e.pr } : {}), ...(lesson.file ? { file: lesson.file } : {}), ...(at ? { at } : {}),
        ...(e.kind === 'correction' && at ? { session: at.slice(0, 10) } : {}),
    };
}
