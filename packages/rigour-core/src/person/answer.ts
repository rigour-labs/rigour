/**
 * A person's answer to an open question, wherever they gave it (Studio, a terminal, the agent's chat): recorded, and
 * carried out by the kind it is about. One way in, so an answer does the same thing from every place.
 */
import { type Decision, type DecisionKind } from './decisions.js';
import { askAboutHabits, habitAnswered } from '../habits/look.js';
import { extraAnswered, planAnswered } from '../plan/approve-plan.js';
import { openQuestions, settleQuestion, type Question } from './questions.js';
import { lessonFromCorrection } from '../review-learning/corrections.js';
import { wordingAnswered } from '../rules/rule-wording.js';

export type Given = Pick<Decision, 'answer' | 'by' | 'via' | 'note'>;

/** What an answer changes, run before it is recorded: one that fails leaves the question open. Returns what it did, in a few words. */
type Effect = (cwd: string, question: Question, given: Given) => string | undefined;

const EFFECTS: Partial<Record<DecisionKind, Effect>> = {
    plan: planAnswered,
    'plan-extra': extraAnswered,
    lesson: (cwd, question, given) => (given.answer === 'yes' ? lessonFromCorrection(cwd, question, given.by) : undefined),
    habit: habitAnswered,
    wording: wordingAnswered,
};

/** What an answer makes room for, once it is recorded: the next question of a kind that comes a few at a time. */
const NEXT: Partial<Record<DecisionKind, (cwd: string) => void>> = { habit: askAboutHabits };

/** Carries out and records a person's answer; the caller has made sure a person gave it. */
export function answerQuestion(cwd: string, id: string, given: Given): { question: Question; decision: Decision; did?: string } {
    const question = openQuestions(cwd).find(q => q.id === id);
    if (!question) throw new Error(`No open question ${id} here: it was answered already, or what it was about is gone.`);
    const did = EFFECTS[question.kind]?.(cwd, question, given);
    const decision = settleQuestion(cwd, question, given);
    try {
        NEXT[question.kind]?.(cwd);
    } catch {
        // the answer stands; the next one is asked when Rigour looks again
    }
    return { question, decision, ...(did ? { did } : {}) };
}
