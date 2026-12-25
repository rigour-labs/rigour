/**
 * `rigour answer`: what waits for a person's yes or no here, and their answer from a terminal. The same list Studio
 * shows and an agent's chat brings up, so an answer in one place settles it in all.
 */
import { fetchTeamInBackground } from '../agents/team-fetch.js';
import chalk from 'chalk';
import { answerQuestion, openQuestions, repositoryTop, type Question } from '@rigour-labs/core';
import { decider } from './git-identity.js';
import { notAPerson } from './rules-person.js';

const KIND: Record<Question['kind'], string> = {
    lesson: 'a lesson', wording: 'a rule\'s wording', habit: 'a habit of your team', plan: 'a plan', 'plan-extra': 'something outside the plan', dismissal: 'a finding', setting: 'a setting',
};

/** The codes that answer in a chat are left out: an agent may read this list, and a code is only the person's. */
function printQuestion(question: Question): void {
    console.log(`\n  ${chalk.cyan(question.id)}  ${chalk.bold(question.ask)} ${chalk.dim(`(${KIND[question.kind]})`)}`);
    for (const line of question.evidence) console.log(`      ${line}`);
    if (question.proposal) console.log(chalk.dim(`      A yes puts in place: ${question.proposal}`));
}

function list(questions: Question[]): number {
    if (!questions.length) {
        console.log('Nothing waits for your answer here.');
        return 0;
    }
    console.log(`${questions.length} question${questions.length === 1 ? '' : 's'} for you:`);
    questions.forEach(printQuestion);
    console.log(chalk.dim('\nAnswer: rigour answer <id> yes|no --note "why". Or in Studio: rigour studio.\n'));
    return 0;
}

const refuse = (why: string): number => {
    console.error(chalk.red(why));
    return 1;
};

/** Returns the exit code. With one question open, `rigour answer yes` needs no id. */
export function answerCommand(from: string, first: string | undefined, second: string | undefined, options: { note?: string }, io: Parameters<typeof notAPerson>[1] = {}): number {
    const cwd = repositoryTop(from) ?? from;
    const questions = openQuestions(cwd);
    if (!first) return list(questions);
    const [id, said] = second === undefined ? [questions.length === 1 ? questions[0].id : undefined, first] : [first, second];
    const answer = said.toLowerCase();
    if (answer !== 'yes' && answer !== 'no') return refuse(`Say yes or no: rigour answer ${id ?? '<id>'} yes`);
    const refused = notAPerson('Answering a question of Rigour\'s', io);
    if (refused) return refuse(refused);
    if (!id) return refuse(questions.length ? 'More than one question waits: name one. rigour answer lists them.' : 'Nothing waits for your answer here.');
    try {
        const { question, did, decision } = answerQuestion(cwd, id, { answer, by: decider(cwd), via: 'terminal', ...(options.note ? { note: options.note } : {}) });
        if (decision.approvedCorrection || (decision.kind === 'habit' && decision.answer === 'yes')) void fetchTeamInBackground(cwd, 'approved');
        console.log(chalk.green(`✔ ${answer === 'yes' ? 'Yes' : 'No'}, to: ${question.ask}`) + (did ? chalk.dim(`\n  ${did}`) : ''));
        return 0;
    } catch (error) {
        return refuse(error instanceof Error ? error.message : String(error));
    }
}
