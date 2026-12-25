/**
 * A person's corrections of an agent's work (human-edits.ts) on their way to being lessons. Rigour runs no model, so the
 * agent that is there when one is found words it as a rule (`rigour learn-reviews --word`), and the person is asked
 * about that rule, with the lines they changed as the evidence. One no agent worded by the next session is asked about
 * as it is. Only a yes makes it a lesson, credited to the person who made the correction; a no is not asked again.
 */
import crypto from 'crypto';
import { decisionOn } from '../person/decisions.js';
import { changePersonFile, readPersonFile } from '../person/person-dir.js';
import { askPerson, openQuestions, type Question } from '../person/questions.js';
import { lessonSymbols, mergeLessons, updateLessons, type ReviewLesson } from './lessons.js';
import { gitText } from './made-here.js';

const FILE = 'corrections.json';
const KEPT = 50;
/** Lines of the change kept as the evidence. */
const MAX_DIFF_LINES = 12;
/** Corrections put to an agent at one stop. */
const WORDED_AT_ONCE = 3;
const RULE_MIN = 12;
const RULE_MAX = 200;

/** What a person changed, as it was found. */
export interface FoundCorrection { file: string; diff: string[]; writtenAt: string }

interface Correction extends FoundCorrection {
    /** The correction itself: the same change to the same file again is the same question. */
    key: string;
    by: string;
    name?: string;
    at: string;
    /** The session whose agent was asked to word it. */
    session?: string;
}

const read = (cwd: string): Correction[] =>
    readPersonFile(cwd, FILE, stored => (Array.isArray((stored as { corrections?: unknown })?.corrections) ? (stored as { corrections: Correction[] }).corrections : undefined), []);

const change = <R>(cwd: string, work: (store: { corrections: Correction[] }) => R): R => changePersonFile(cwd, FILE, () => ({ version: 1, corrections: read(cwd) }), work);

/** Who is at this machine: their git email, which decisions are recorded under, and the name they are credited by. */
function personHere(cwd: string): { by: string; name?: string } {
    const name = gitText(cwd, ['config', 'user.name'])?.trim();
    return { by: gitText(cwd, ['config', 'user.email'])?.trim() || 'a person', ...(name ? { name } : {}) };
}

/** Keeps corrections for their wording; one asked about or answered before is not new. Returns how many are. */
export function addCorrections(cwd: string, found: FoundCorrection[]): number {
    const person = personHere(cwd);
    const at = new Date().toISOString();
    const asked = new Set(openQuestions(cwd).map(q => q.key));
    return change(cwd, store => {
        const fresh = found.map(({ diff, ...rest }): Correction => {
            const lines = diff.slice(0, MAX_DIFF_LINES);
            return { ...rest, diff: lines, key: `edit-${crypto.createHash('sha256').update(`${rest.file}\u0000${lines.join('\n')}`).digest('hex').slice(0, 12)}`, ...person, at };
        }).filter(c => !asked.has(c.key) && !decisionOn(cwd, 'lesson', c.key) && !store.corrections.some(known => known.key === c.key));
        store.corrections = [...store.corrections, ...fresh].slice(-KEPT);
        return fresh.length;
    });
}

const plainText = (c: Correction): string => `In ${c.file}, a person changed what the agent wrote:\n${c.diff.join('\n')}`;

/** Puts a correction to the person: the rule an agent worded, else their change as it was. */
function ask(cwd: string, c: Correction, rule?: string): Question | undefined {
    return askPerson(cwd, {
        kind: 'lesson', key: c.key,
        ask: rule ? `You changed what an agent wrote in ${c.file}. Approve this rule for every agent and share its wording with your configured team on sync: "${rule}"` : `You changed what an agent wrote in ${c.file}. Should agents do it your way from now on?`,
        evidence: [`${c.file}, ${dayOf(c.at)}`, ...c.diff],
        ...(rule ? { proposal: rule } : {}),
        data: { file: c.file, diff: c.diff, text: plainText(c), by: c.by, ...(c.name ? { name: c.name } : {}), at: c.at, writtenAt: c.writtenAt },
    });
}

/** `Dec 23`, as a person credits a day. */
export const dayOf = (at: string): string => new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

/**
 * At a stop: the request to the agent that is there to word the corrections nobody was asked to word yet; '' when there
 * are none. One an earlier session's agent left unworded goes to the person as it is, and so do all when `hold` is
 * false (the agent is let go: report-only).
 */
export function wordingRequest(cwd: string, session: string, hold: boolean): string {
    const waiting = read(cwd);
    if (waiting.length === 0) return '';
    const late = waiting.filter(c => !hold || (c.session !== undefined && c.session !== session));
    for (const c of late) ask(cwd, c);
    const now = waiting.filter(c => !late.includes(c) && c.session === undefined).slice(0, WORDED_AT_ONCE);
    if (late.length || now.length) {
        const keys = (of: Correction[]) => new Set(of.map(c => c.key));
        const [gone, put] = [keys(late), keys(now)];
        change(cwd, store => { store.corrections = store.corrections.filter(c => !gone.has(c.key)).map(c => (put.has(c.key) ? { ...c, session } : c)); });
    }
    if (now.length === 0) return '';
    return [
        `A person changed what an agent wrote here. Word each change as the general rule behind it: one short imperative sentence that would have prevented it, about any code it applies to. The person is then asked whether it is the rule they meant.`,
        ...now.map(c => `- ${c.key} ${c.file}\n${c.diff.map(line => `    ${line}`).join('\n')}`),
        'For each: rigour learn-reviews --word <key> --as "<the rule>"',
    ].join('\n');
}

/** An agent's wording of a correction, put to the person. Throws what is wrong with it. */
export function wordCorrection(cwd: string, key: string, wording: string): Question | undefined {
    const rule = wording.replace(/\s+/g, ' ').trim();
    const correction = read(cwd).find(c => c.key === key);
    if (!correction) throw new Error(`No correction ${key} waits for a wording here.`);
    if (rule.length < RULE_MIN || rule.length > RULE_MAX) throw new Error(`The rule is one sentence of ${RULE_MIN} to ${RULE_MAX} characters.`);
    const question = ask(cwd, correction, rule);
    change(cwd, store => { store.corrections = store.corrections.filter(c => c.key !== key); });
    return question;
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/** A person's yes to a correction: the lesson it becomes, credited to whoever made the correction. */
export function lessonFromCorrection(cwd: string, question: Question, by: string): string {
    const data = question.data ?? {};
    const rule = question.proposal ?? text(data.text);
    const file = text(data.file);
    const at = text(data.at) || question.at;
    const changed = Array.isArray(data.diff) ? data.diff.map(text).filter(line => /^[-+]/.test(line)).map(line => line.slice(1)) : [];
    const lesson: ReviewLesson = {
        id: crypto.createHash('sha256').update(`${file}\u0000${rule}`).digest('hex').slice(0, 12),
        text: rule, file, symbols: question.proposal ? lessonSymbols(rule, changed) : [], state: 'candidate',
        evidence: [{ kind: 'correction', pr: 0, comment: question.key, author: text(data.by) || by, ...(text(data.name) ? { name: text(data.name) } : {}), text: text(data.text), detail: `edited after the agent's write of ${text(data.writtenAt)}; confirmed by ${by}`, at }],
        createdAt: at, updatedAt: new Date().toISOString(),
    };
    updateLessons(cwd, stored => { stored.splice(0, stored.length, ...mergeLessons(stored, [lesson]).lessons); });
    return `Agents are told from now on: ${rule.split('\n')[0]}`;
}
