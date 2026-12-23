/**
 * `rigour rules`: the rules a team wrote for itself, what breaking each does, and how each gets checked. `set` changes
 * what a break does (a person's decision when it lets more through); `answer` is the agent's reply to a rule it was
 * asked about at the finish; `word` its wording of a rule that names nothing to check, for a person's yes.
 */
import chalk from 'chalk';
import fs from 'fs';
import { agentRunning, answerRule, callJudgment, howChecked, openQuestions, proposeWording, readAllRepoRules, readWordings, rememberMode, repositoryTop, ruleWhere, RULE_MODES, wordingAsk, type RepoRule, type RuleMode } from '@rigour-labs/core';
import { notAPerson, typed } from './rules-person.js';
import { writeTeamSettings } from './studio-team-settings.js';

const LEVEL: Record<RuleMode, number> = { off: 0, warn: 1, stop: 2 };
/** The rule's words kept beside its id in rigour.yml, for whoever reads the file. */
const WORDS_KEPT = 120;

export interface ListedRule {
    id: string;
    source: string;
    line?: number;
    text: string;
    mode: RuleMode;
    /** A person set it; otherwise it follows from the rule's wording. */
    chosen: boolean;
    /** How a break is found without the AI reviewer; `nothing` when it is not. */
    checked: 'words' | 'agent' | 'nothing';
}

export function listRules(cwd: string): ListedRule[] {
    return readAllRepoRules(cwd).map(rule => ({ id: rule.id, source: rule.source, ...(rule.line ? { line: rule.line } : {}), text: rule.text, mode: rule.mode ?? 'warn', chosen: !!rule.chosen, checked: checkedBy(rule) }));
}

/** An advice rule is never asked about, so only its words can catch it. */
function checkedBy(rule: RepoRule): ListedRule['checked'] {
    const how = howChecked(rule);
    return rule.mode === 'off' || (rule.mode === 'warn' && how === 'agent') ? 'nothing' : how;
}

export interface SetRule { id?: unknown; mode?: unknown; create?: unknown }

/** Writes a rule's mode to rigour.yml (null: back to its wording) and records that a person did. The caller has made sure one did. */
export function setRule(cwd: string, given: SetRule): { diff: string; rules: ListedRule[] } {
    const { id, mode } = given;
    if (mode !== null && !RULE_MODES.includes(mode as RuleMode)) throw new Error('mode is stop, warn, off, or null for the rule\'s own wording');
    const rule = readAllRepoRules(cwd).find(r => r.id === id);
    if (!rule) throw new Error(`no rule ${String(id)} here: rigour rules lists them`);
    const words = rule.text.length > WORDS_KEPT ? `${rule.text.slice(0, WORDS_KEPT - 1)}…` : rule.text;
    const diff = writeTeamSettings(cwd, [[['rules', rule.id], mode === null ? null : { mode, rule: words }]], given.create === true);
    rememberMode(cwd, rule.id, mode as RuleMode | null);
    return { diff, rules: listRules(cwd) };
}

const HOW: Record<ListedRule['checked'], string> = {
    words: 'by its words, on every edit',
    agent: 'by asking the agent that wrote the change',
    nothing: 'only by the AI reviewer, when it is on',
};

/** Where a rule nothing can check stands: worded and waiting, called judgment, or neither. */
function wordingNotes(cwd: string): (id: string) => string {
    const waiting = new Set(openQuestions(cwd).filter(q => q.kind === 'wording').map(q => q.key));
    const judged = new Map(readWordings(cwd).judgment.map(j => [j.rule, j.why]));
    return id => {
        if (waiting.has(id)) return 'A clearer wording waits for your yes or no: rigour answer';
        return judged.has(id) ? `Names no file or code; an agent says that is right for it: ${judged.get(id)}` : `Names no file or code. A clearer wording: ask your agent to run rigour rules word ${id}`;
    };
}

export function rulesCommand(from: string, options: { json?: boolean }): void {
    const cwd = repositoryTop(from) ?? from;
    const rules = listRules(cwd);
    if (options.json) return console.log(JSON.stringify({ rules }, null, 2));
    if (rules.length === 0) return console.log('No written rules here. Rigour reads AGENTS.md, CLAUDE.md, REVIEW.md, Cursor rules and .github/copilot-instructions.md.');
    const wordingNote = wordingNotes(cwd);
    for (const mode of [...RULE_MODES]) {
        const listed = rules.filter(r => r.mode === mode);
        if (listed.length === 0) continue;
        console.log(chalk.bold(`\n${{ stop: 'A break stops the work', warn: 'A break is only said', off: 'Off' }[mode]} (${listed.length})`));
        for (const r of listed) {
            console.log(`  ${chalk.cyan(r.id)}  ${ruleWhere(r)}${r.chosen ? chalk.dim(' (set by a person)') : ''}\n    ${r.text.length > 160 ? `${r.text.slice(0, 159)}…` : r.text}`);
            if (mode === 'stop') console.log(chalk.dim(`    Checked ${HOW[r.checked]}${r.checked === 'nothing' ? `\n    ${wordingNote(r.id)}` : ''}`));
        }
    }
    console.log(chalk.dim('\nChange one: rigour rules set <id> stop|warn|off|default, or in Studio. The wording is changed in its file.\n'));
}

export async function rulesSetCommand(from: string, id: string, asked: string, options: { create?: boolean }): Promise<void> {
    const cwd = repositoryTop(from) ?? from;
    const rule = listRules(cwd).find(r => r.id === id);
    const mode = asked === 'default' ? null : asked;
    if (!rule) return fail(`no rule ${id} here: rigour rules lists them`);
    // Letting more through is a person's call; making a rule stricter is anyone's.
    const looser = mode === null || (RULE_MODES.includes(mode as RuleMode) && LEVEL[mode as RuleMode] < LEVEL[rule.mode]);
    const refused = looser ? notAPerson('Loosening a rule') : undefined;
    if (refused) return fail(refused);
    if (looser && !await typed(`\n${ruleWhere(rule)}: ${rule.text}\nFrom ${rule.mode} to ${mode ?? 'what its wording says'}?`, 'yes')) return fail('Not changed.');
    try {
        const { diff } = setRule(cwd, { id, mode, create: options.create });
        console.log(chalk.green('✔ Changed. Commit rigour.yml so it holds for the team:'));
        console.log(diff);
    } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        fail(/there is no rigour\.yml/.test(reason) ? 'There is no rigour.yml here, and creating one makes this the team\'s setup: add --create if that is what you want.' : reason);
    }
}

export function rulesAnswerCommand(from: string, id: string, options: { verdict: string; quote?: string; note?: string }): void {
    try {
        const answer = answerRule(repositoryTop(from) ?? from, { rule: id, ...options });
        console.log(`Recorded as ${agentRunning() ? 'the agent\'s' : 'your'} answer: ${answer.verdict}${answer.file ? `, ${answer.file}:${answer.line}` : ''}. It holds until a file it is about changes.`);
    } catch (error) {
        fail(error instanceof Error ? error.message : String(error));
    }
}

/** With neither option: what an agent is to do with the rule, for a person who starts it themselves. */
export function rulesWordCommand(from: string, id: string, options: { as?: string; judgment?: string }, input: () => string = () => fs.readFileSync(0, 'utf8')): void {
    const cwd = repositoryTop(from) ?? from;
    try {
        if (options.as !== undefined && options.judgment !== undefined) throw new Error('Give a wording or call it judgment, not both.');
        if (options.judgment !== undefined) {
            callJudgment(cwd, id, options.judgment);
            console.log('Recorded: this rule is about judgment, and Rigour does not ask for a wording again.');
        } else if (options.as !== undefined) {
            const question = proposeWording(cwd, id, options.as === '-' ? input() : options.as);
            console.log(['The person is asked:', question.ask, ...question.evidence.map(line => `  - ${line}`), `Only they can answer it: in their terminal (rigour answer ${question.id} yes|no), in the chat, or in Studio. Do not change the rule yourself.`].join('\n'));
        } else {
            console.log(`This rule names no file or code, so nothing can check it.\n${wordingAsk(cwd, id)}`);
        }
    } catch (error) {
        fail(error instanceof Error ? error.message : String(error));
    }
}

function fail(message: string): void {
    console.error(chalk.red(message));
    process.exitCode = 1;
}
