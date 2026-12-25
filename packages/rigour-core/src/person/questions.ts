/**
 * What waits for a person's yes or no: a lesson, a habit, a clearer wording for a rule, a plan, something outside the
 * plan. Each is asked once, with its evidence. The same list feeds Studio, the terminal and the agent's chat, so an
 * answer in one place settles it in all. Kept with the decisions, outside the repository (person-dir.ts).
 *
 * In a chat a person answers `yes 4821`. The code is shown to the person and never to the agent where the tool can keep
 * the two apart, so the agent cannot answer for them (a tool may start a turn by itself and send it as a prompt).
 */
import { createHash, randomInt } from 'crypto';
import { decisionOn, recordDecision, type Decision, type DecisionKind } from './decisions.js';
import { changePersonFile, readPersonFile } from './person-dir.js';

const FILE = 'questions.json';
/** Sessions remembered as asked: enough that a long-lived one is never asked twice. */
const SESSIONS_KEPT = 500;
/** What an agent's chat may bring up by itself, in this order. A plan is asked about when it is made, never as an aside. */
const IN_PASSING: DecisionKind[] = ['lesson', 'wording', 'habit'];

export interface Question {
    id: string;
    /** Four digits the person types back; shown to them, never written for the agent. */
    code: string;
    kind: DecisionKind;
    key: string;
    /** The question, one sentence that a yes or a no answers. */
    ask: string;
    /** What it rests on, a line each: the files, the correction, the review comments. */
    evidence: string[];
    /** The words a yes puts in place: the rule, the habit's sentence, the plan. */
    proposal?: string;
    /** What the answer's effect needs (person/answer.ts). */
    data?: Record<string, unknown>;
    at: string;
}

export type NewQuestion = Omit<Question, 'id' | 'code' | 'at'>;

interface Store { questions: Question[]; sessions: string[] }

function readStore(cwd: string): Store {
    return readPersonFile<Store>(cwd, FILE, read => {
        const store = read as Partial<Store> | null;
        return Array.isArray(store?.questions) ? { questions: store.questions, sessions: Array.isArray(store.sessions) ? store.sessions : [] } : undefined;
    }, { questions: [], sessions: [] });
}

const change = <R>(cwd: string, work: (store: Store) => R): R => changePersonFile(cwd, FILE, () => readStore(cwd), work);

export const openQuestions = (cwd: string): Question[] => readStore(cwd).questions;

/**
 * Puts a question to the person, or brings the open one up to date. Undefined when a person has answered it before:
 * a no is an answer too, and nothing is asked twice.
 */
export function askPerson(cwd: string, question: NewQuestion): Question | undefined {
    if (decisionOn(cwd, question.kind, question.key)) return undefined;
    const id = createHash('sha256').update(`${question.kind}\u0000${question.key}`).digest('hex').slice(0, 8);
    return change(cwd, store => {
        const open = store.questions.find(q => q.id === id);
        if (open) return Object.assign(open, question);
        const taken = new Set(store.questions.map(q => q.code));
        let code = '';
        do code = String(randomInt(1000, 10_000)); while (taken.has(code));
        const asked: Question = { id, code, ...question, at: new Date().toISOString() };
        store.questions.push(asked);
        return asked;
    });
}

/** Takes a question off the list unanswered: what it was about is gone. */
export function withdrawQuestion(cwd: string, kind: DecisionKind, key: string): void {
    if (openQuestions(cwd).some(q => q.kind === kind && q.key === key)) change(cwd, store => { store.questions = store.questions.filter(q => q.kind !== kind || q.key !== key); });
}

/** The one question a session's chat brings up by itself, marked as brought up; undefined once the session has had one. */
export function questionForSession(cwd: string, session: string): Question | undefined {
    const waiting = readStore(cwd);
    if (waiting.sessions.includes(session) || !waiting.questions.some(q => IN_PASSING.includes(q.kind))) return undefined;
    return change(cwd, store => {
        const next = IN_PASSING.flatMap(kind => store.questions.filter(q => q.kind === kind))[0];
        if (next) store.sessions = [...store.sessions, session].slice(-SESSIONS_KEPT);
        return next;
    });
}

/** Records the person's answer and takes the question off the list. What a yes does is person/answer.ts's. */
export function settleQuestion(cwd: string, question: Question, given: Pick<Decision, 'answer' | 'by' | 'via' | 'note'>): Decision {
    const approvedCorrection = question.kind === 'lesson' && given.answer === 'yes' && question.proposal && typeof question.data?.file === 'string'
        ? createHash('sha256').update(question.data.file + '\u0000' + question.proposal).digest('hex') : undefined;
    const decision = recordDecision(cwd, { kind: question.kind, key: question.key, ...given, ...(approvedCorrection ? { approvedCorrection } : {}) });
    change(cwd, store => { store.questions = store.questions.filter(q => q.id !== question.id); });
    return decision;
}

const TYPED = /^\s*(yes|no)\s+(\d{4})\b[\s.,:;!-]*([\s\S]*)$/i;

/** The open question a typed prompt answers (`yes 4821`, `no 4821 we moved off that`); undefined when it is not an answer. */
export function typedAnswer(cwd: string, prompt: string): { question: Question; answer: Decision['answer']; note?: string } | undefined {
    const said = TYPED.exec(prompt);
    const question = said ? openQuestions(cwd).find(q => q.code === said[2]) : undefined;
    if (!said || !question) return undefined;
    const note = said[3].trim();
    return { question, answer: said[1].toLowerCase() as Decision['answer'], ...(note ? { note } : {}) };
}
