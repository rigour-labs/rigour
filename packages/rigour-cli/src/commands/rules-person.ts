/**
 * What only a person decides (accepting a break of a written rule or letting more through than its wording does,
 * dismissing a finding, settling a lesson, loosening a setting), asked at a terminal and refused to an agent: by the variable its shell carries, and by there being no
 * terminal to answer at, which is how agents run commands. Studio takes the same decisions from a person's browser.
 */
import chalk from 'chalk';
import readline from 'readline/promises';
import { agentRunning, overrideRule, RULE_OVERRIDES, type RuleBreak } from '@rigour-labs/core';
import { decider } from './git-identity.js';

/** Why this process may not decide for a person; undefined when a person is at it. */
export function notAPerson(what: string, io: { env?: NodeJS.ProcessEnv; tty?: boolean } = {}): string | undefined {
    const tty = io.tty ?? (!!process.stdin.isTTY && !!process.stdout.isTTY);
    const agent = agentRunning(io.env ?? process.env, tty);
    if (agent) return `${what} is a person's decision, and this shell is ${agent}'s. Tell the person: they can do it in their own terminal, or in Studio (rigour studio).`;
    if (!tty) return `${what} is a person's decision: run it in a terminal, where it asks, or use Studio (rigour studio).`;
    return undefined;
}

/** Asks for `word` typed out; a bare Enter or a y pressed in passing decides nothing. */
export async function typed(question: string, word: string): Promise<boolean> {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    try {
        return (await rl.question(`${question}\nType ${word} to go on: `)).trim().toLowerCase() === word;
    } finally {
        rl.close();
    }
}

/** Asks the person at this terminal to type `word`; why nothing was decided, or undefined once they did. */
export async function decidedByAPerson(what: string, question: string, word: string): Promise<string | undefined> {
    const refused = notAPerson(what);
    if (refused) return refused;
    return await typed(`\n${question}`, word) ? undefined : 'Nothing decided.';
}

/** A person accepts a broken rule. Returns why it was refused; undefined once it is recorded. */
export async function overrideAsPerson(cwd: string, broken: RuleBreak, reason: string): Promise<string | undefined> {
    const refused = notAPerson('Accepting a broken rule');
    if (refused) return refused;
    console.log(`\n${chalk.bold(broken.source)} says: ${broken.text}\n${chalk.bold(`${broken.file}${broken.line ? `:${broken.line}` : ''}`)}  ${broken.code}\n`);
    if (!await typed('Accept this break of the rule, for this line only?', 'accept')) return 'Not accepted: the rule still holds.';
    const entry = overrideRule(cwd, broken.key, reason, decider(cwd));
    console.log(chalk.green('✔ Accepted, for this line.') + chalk.dim(` By ${entry.by}: ${entry.reason}. Commit ${RULE_OVERRIDES} so your team sees it; a check that reads the base counts it once it is merged.`));
    return undefined;
}
