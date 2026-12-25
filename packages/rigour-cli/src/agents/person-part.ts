/**
 * What waits for a person's yes or no, in the agent's own chat: the answer they type is carried out and the agent told
 * of it, and one open question per session is put to them.
 *
 * It is put to them as the agent finishes, in the line the tool shows the person and not the agent: that is when they
 * read, their next message is the natural place to answer, and nothing breaks into the work. Cursor has no such line,
 * so there the agent is told that a question waits in Studio, and what about, never the code that answers it.
 */
import { fetchTeamInBackground } from './team-fetch.js';
import { answerQuestion, questionForSession, typedAnswer, type Question } from '@rigour-labs/core';
import { hookProfileConflict } from '@rigour-labs/core/profile';
import { decider } from '../commands/git-identity.js';
import { repositoryTopOf } from './brief-settings.js';
import type { Part } from './moments.js';

const LOOKS_LIKE_ONE = /^\s*(?:yes|no)\s+\d{4}\b/i;
const EVIDENCE_SHOWN = 3;

/** `yes 4821` typed in the chat. */
export const takeAnswer: Part = event => {
    if (!LOOKS_LIKE_ONE.test(event.prompt ?? '')) return undefined;
    const root = repositoryTopOf(event.cwd);
    const given = root && typedAnswer(root, event.prompt ?? '');
    if (!root || !given) return undefined;
    try {
        const { did, decision } = answerQuestion(root, given.question.id, { answer: given.answer, by: decider(root), via: 'chat', ...(given.note ? { note: given.note } : {}) });
        if (decision.approvedCorrection || (decision.kind === 'habit' && decision.answer === 'yes')) void fetchTeamInBackground(root, 'approved');
        const outcome = `${given.answer}${given.note ? ` (${given.note})` : ''}.${did ? ` ${did}` : ''}`;
        return { context: [`The person answered a question Rigour asked them, "${given.question.ask}": ${outcome} It is settled; go on by it.`], toPerson: `Rigour recorded your answer: ${outcome}` };
    } catch (error) {
        const why = error instanceof Error ? error.message : String(error);
        return { context: ['The person answered a question of Rigour\'s, and the answer could not be recorded; they were told why.'], toPerson: `Rigour could not record your answer: ${why}` };
    }
};

/** Cursor, at a prompt: that a question waits, and where. */
export const askThroughCursor: Part = event => {
    const root = event.tool === 'cursor' && event.session ? repositoryTopOf(event.cwd) : undefined;
    const question = root && !hookProfileConflict(root) ? questionForSession(root, event.session) : undefined;
    return question && { context: [`Rigour has a question for the person: ${question.ask} Only they can answer it, in Studio (rigour studio) or with rigour answer in their own terminal. Mention it once, at the end of your reply; do not answer it for them.`] };
};

function questionText(question: Question): string {
    const evidence = question.evidence.slice(0, EVIDENCE_SHOWN).map(line => `\n  - ${line}`).join('');
    return `Rigour asks: ${question.ask}${evidence}\nAnswer here: yes ${question.code}  or  no ${question.code}. Or later, in Studio (rigour studio).`;
}

/** The question a session's end puts to the person, said to them alone; undefined once the session has had its one. */
export function questionAtFinish(cwd: string, session: string): string | undefined {
    const root = repositoryTopOf(cwd);
    const question = root && !hookProfileConflict(root) ? questionForSession(root, session) : undefined;
    return question && questionText(question);
}
