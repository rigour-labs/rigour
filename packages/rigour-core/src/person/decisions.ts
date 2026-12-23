/**
 * What a person decided here, one line per decision, newest last: a finding dismissed, a lesson approved, a setting
 * loosened, a habit accepted, a plan agreed to. The files in the repository say the same for the team, but an agent can
 * write those: a decision that only a person may make counts from this record, or once it is on the base of the change.
 */
import { changePersonFile, readPersonFile } from './person-dir.js';

const FILE = 'decisions.json';

export type DecisionKind = 'dismissal' | 'lesson' | 'setting' | 'habit' | 'wording' | 'plan' | 'plan-extra';

export interface Decision {
    kind: DecisionKind;
    /** What was decided on, in its kind's own words: a finding's key, a lesson's id, a habit's key. */
    key: string;
    answer: 'yes' | 'no';
    by: string;
    /** Where the person answered: their terminal, Studio, or the agent's own chat (person/questions.ts). */
    via: 'terminal' | 'studio' | 'chat';
    at: string;
    note?: string;
}

function readDecisions(cwd: string): Decision[] {
    return readPersonFile(cwd, FILE, read => (Array.isArray((read as { decisions?: unknown })?.decisions) ? (read as { decisions: Decision[] }).decisions : undefined), []);
}

/** Records a person's decision. The caller has made sure a person is deciding. */
export function recordDecision(cwd: string, decision: Omit<Decision, 'at'>): Decision {
    const made: Decision = { ...decision, at: new Date().toISOString() };
    changePersonFile(cwd, FILE, () => ({ version: 1, decisions: readDecisions(cwd) }), store => { store.decisions.push(made); });
    return made;
}

/** The last thing a person decided about it here; undefined when nobody has. */
export function decisionOn(cwd: string, kind: DecisionKind, key: string): Decision | undefined {
    return readDecisions(cwd).filter(d => d.kind === kind && d.key === key).at(-1);
}

/** The keys a person's last word on is `answer`. */
export function decidedKeys(cwd: string, kind: DecisionKind, answer: Decision['answer'] = 'yes'): Set<string> {
    const last = new Map(readDecisions(cwd).filter(d => d.kind === kind).map(d => [d.key, d.answer]));
    return new Set([...last].filter(([, given]) => given === answer).map(([key]) => key));
}
