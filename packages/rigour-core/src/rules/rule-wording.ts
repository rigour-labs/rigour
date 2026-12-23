/**
 * A clearer wording for a must rule nothing can check, because it names no file or code. Rigour runs no model: the agent
 * that is there reads the code and words it (`rigour rules word`), or says the rule is a matter of judgment, which is
 * remembered. A person sees the old words and the new ones and answers once. A yes changes that one rule in its file,
 * uncommitted; a no leaves it, and it is not asked again.
 */
import fs from 'fs';
import path from 'path';
import { decisionOn } from '../person/decisions.js';
import { askPerson, openQuestions, withdrawQuestion, type Question } from '../person/questions.js';
import { captureHumanEdits, recordAfterAgentCommit } from '../review-learning/human-edits.js';
import { gitText } from '../review-learning/made-here.js';
import { readRepoRules, rulesForDiff, ruleCovers, VENDORED, type RepoRule } from '../review-learning/repo-rules.js';
import { isGeneratedSource } from '../review/generated-files.js';
import { parseDiff } from '../utils/diff.js';
import { onChange, ruleWhere } from './rule-check.js';
import { orderSentences } from './rule-strength.js';
import { reword, wordsOf } from './rule-text.js';
import { howChecked } from './rule-words.js';
import { checkWording, type CheckedWording } from './wording-check.js';
import { readWordings, rememberWording } from './wording-state.js';

/** Between two rules Rigour brings up by itself. */
const ASK_EVERY_MS = 24 * 60 * 60 * 1000;
/** Rules sharing the change's words that are looked at for one to ask about. */
const LOOKED_AT = 50;
/** The last commits a new wording is tried on. */
const COMMITS_TRIED = 50;
const MIN_WHY = 10;

const isVague = (rule: RepoRule): boolean => rule.requirement && howChecked(rule) === 'nothing';

/** Reads a text file; undefined when it is not there or not text that can be written back as it was. */
function readText(file: string): string | undefined {
    try {
        const raw = fs.readFileSync(file);
        const text = raw.toString('utf8');
        return Buffer.from(text, 'utf8').equals(raw) ? text : undefined;
    } catch {
        return undefined;
    }
}

/** What a rules file says about itself. "Do not edit" anywhere else in it is as likely one of its rules. */
const saysOfItself = (text: string): string => (text.slice(0, 1024).match(/<!--[\s\S]*?-->|^.*\bthis file (?:is|was)\b.*$/gim) ?? []).join('\n');

/** Why a rule's file is not one Rigour changes for a person; undefined when it is. */
function notOurs(cwd: string, source: string): string | undefined {
    // A rules file may be a link to another: what a change would touch is the file it leads to.
    const real = path.relative(fs.realpathSync(cwd), fs.realpathSync(path.join(cwd, source))).split(path.sep).join('/');
    if (real.startsWith('..') || path.isAbsolute(real)) return `${source} is a link to a file outside this repository: change the rule there.`;
    if (VENDORED.test(real)) return `${real} is another project's: change the rule there.`;
    if (!gitText(cwd, ['ls-files', '--', real])?.trim()) return `git does not track ${real}, so nobody could review or undo a change to it: change the rule by hand.`;
    if (isGeneratedSource(real, saysOfItself(readText(path.join(cwd, real)) ?? ''))) return `${real} is generated: change the rule in what it is made from.`;
    return undefined;
}

/** A rule's own words in its file, for the agent to word and the person to compare; undefined when they cannot be told from what is around them. */
function ownWords(cwd: string, rule: RepoRule): string | undefined {
    const text = readText(path.join(cwd, rule.source));
    return text === undefined ? undefined : wordsOf(text.split('\n'), rule)?.text;
}

function vagueRule(cwd: string, id: string): RepoRule {
    const rule = readRepoRules(cwd).find(r => r.id === id);
    if (!rule) throw new Error(`No rule ${id} here: rigour rules lists them.`);
    if (!isVague(rule)) throw new Error(`Rule ${id} needs no other wording: ${rule.requirement ? 'it names what it is about' : 'a break of it is only said, never held'}.`);
    if (decisionOn(cwd, 'wording', id)) throw new Error(`A person has answered about a wording for rule ${id}: it stays as they left it.`);
    if (openQuestions(cwd).some(q => q.kind === 'wording' && q.key === id)) throw new Error(`A wording for rule ${id} waits for a person's answer already.`);
    const reason = notOurs(cwd, rule.source);
    if (reason) throw new Error(reason);
    return rule;
}

/** What the agent is told to do with one rule. */
function instructions(cwd: string, rule: RepoRule): string {
    const words = ownWords(cwd, rule);
    const under = rule.headings?.length ? ` (under "${rule.headings.join(' > ')}")` : '';
    return [
        `[${rule.id}] ${ruleWhere(rule)}${under}: ${words}`,
        ...(words !== rule.text ? [`The whole rule, whose other lines stay as they are: ${rule.text}`] : []),
        'Read the code this rule is about, then word it so that it names that file, folder or function in backticks, a path from the repository\'s top. Ask exactly what it asks, no more and no less, and keep its must or never. A person then says yes or no to your wording.',
        `rigour rules word ${rule.id} --as '<the rule, reworded>'   (single quotes keep the backticks; --as - reads it from standard input)`,
        `When no file or code could settle it, say so, and it is not asked again: rigour rules word ${rule.id} --judgment '<why>'`,
    ].join('\n');
}

/** The request for one rule's wording, for whoever hands it to an agent. Throws when there is none to word. */
export const wordingAsk = (cwd: string, id: string): string => instructions(cwd, vagueRule(cwd, id));

/** Takes a waiting wording off the list once its rule no longer reads as it did. */
function withdrawGone(cwd: string): void {
    const waiting = openQuestions(cwd).filter(q => q.kind === 'wording');
    if (!waiting.length) return;
    const here = new Set(readRepoRules(cwd).map(r => r.id));
    for (const q of waiting) if (!here.has(q.key)) withdrawQuestion(cwd, 'wording', q.key);
}

/** The rule to bring up: one nothing can check, that this change's words or folder make its business, and that nobody was asked about. */
function ruleToAsk(cwd: string, diff: string): RepoRule | undefined {
    const { asked, judgment } = readWordings(cwd);
    const settled = new Set([...asked, ...judgment].map(entry => entry.rule));
    const open = (rule: RepoRule) => isVague(rule) && !settled.has(rule.id) && !decisionOn(cwd, 'wording', rule.id);
    const files = Object.keys(parseDiff(diff));
    const near = rulesForDiff(cwd, diff, true, LOOKED_AT, false, { keep: open });
    const inFolder = () => readRepoRules(cwd).filter(rule => (rule.scope || rule.globs) && open(rule) && files.some(f => ruleCovers(rule, f)));
    const fit = (rules: RepoRule[]) => rules.find(rule => !notOurs(cwd, rule.source) && ownWords(cwd, rule));
    return fit(near) ?? fit(inFolder());
}

/** Whether Rigour may bring a rule up now, before anything is read for it: once a day and once a session, never while one waits for the person. */
export function mayAskWording(cwd: string, session: string): boolean {
    const { asked } = readWordings(cwd);
    const last = asked.at(-1);
    if (asked.some(a => a.session === session) || (last && Date.now() - Date.parse(last.at) < ASK_EVERY_MS)) return false;
    withdrawGone(cwd);
    return !openQuestions(cwd).some(q => q.kind === 'wording');
}

/** At a finish with nothing left to settle: the request to word one rule the change touched, once per rule; '' when there is none. */
export function ruleWordingRequest(cwd: string, session: string, diff: string): string {
    const rule = ruleToAsk(cwd, diff);
    if (!rule) return '';
    rememberWording(cwd, 'asked', { rule: rule.id, session });
    return `Your change is done. One thing about a rule your team wrote, not about your change: it names no file or code, so nothing can check it.\n${instructions(cwd, rule)}`;
}

/** The agent's word that a rule is about judgment: it is not asked about again. */
export function callJudgment(cwd: string, id: string, why: string): void {
    const rule = vagueRule(cwd, id);
    if (why.trim().length < MIN_WHY) throw new Error('Say in a few words why no file or code settles this rule.');
    rememberWording(cwd, 'judgment', { rule: rule.id, why: why.trim() });
}

const counted = (n: number, thing: string): string => `${n} ${thing}${n === 1 ? '' : 's'}`;

function namesLine({ how, names, notLookedUp }: CheckedWording): string {
    const listed = names.map(({ name, files, kind }) => `\`${name}\` (${kind === 'path' ? '' : 'used in '}${counted(files, 'file')}${kind === 'ban' ? ' now' : ''})`).join(', ');
    const then = how === 'words' ? `an added line that uses ${names.filter(n => n.kind === 'ban').map(n => `\`${n.name}\``).join(' or ')} stops the work` : 'an agent whose change touches that is asked about the rule before it finishes, and its answer is its own word';
    return `Nothing checks the old one, which names no file or code. The new one names ${listed || 'what the rule already quoted'}: ${then}.${notLookedUp.length ? ` Not looked up: ${notLookedUp.map(name => `\`${name}\``).join(', ')}.` : ''}`;
}

/** What the new wording would have done to the last commits, one line; '' where git has none to tell. */
function lastCommits(cwd: string, rule: RepoRule): string {
    // Not a first commit, nor the oldest of a shallow clone: git shows either as if it wrote every file.
    const log = gitText(cwd, ['log', '-n', String(COMMITS_TRIED), '--min-parents=1', '--max-parents=1', '--unified=0', '--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/', '--format=%x00', '-p']);
    const commits = (log ?? '').split('\0').slice(1);
    if (!commits.length) return '';
    const seen = commits.map(diff => onChange(rule, diff));
    const [broken, asked] = (['broken', 'asked'] as const).map(what => seen.filter(s => s === what).length);
    return `In the last ${counted(commits.length, 'commit')} it would have been ${howChecked(rule) === 'words' ? `broken ${counted(broken, 'time')}` : `asked about ${counted(broken + asked, 'time')}`}.`;
}

/** A wording put to the person, checked first. Throws what is wrong with it. */
export function proposeWording(cwd: string, id: string, wording: string): Question {
    const rule = vagueRule(cwd, id);
    const text = readText(path.join(cwd, rule.source));
    const old = ownWords(cwd, rule);
    if (text === undefined || !old) throw new Error(`The words of rule ${id} cannot be told from what is around them in ${rule.source}: change it by hand.`);
    const proposal = wording.replace(/\s+/g, ' ').trim();
    if (!proposal) throw new Error('Give the new wording.');
    const { after } = reword(rule.source, text, old, proposal, rule.line)!;
    const placed: RepoRule = { ...after, ...(rule.scope ? { scope: rule.scope } : {}) };
    const checked = checkWording(cwd, rule, placed);
    const [had, has] = [rule, placed].map(r => orderSentences(r.text).length);
    return askPerson(cwd, {
        kind: 'wording', key: rule.id,
        ask: `Should the rule at ${ruleWhere(rule)} say "${proposal}" instead of what it says now?`,
        evidence: [
            `It says now: "${old}"`,
            namesLine(checked),
            ...(had === has ? [] : [`It gives ${counted(has, 'order')} where the old one gives ${had}: read both.`]),
            ...[lastCommits(cwd, placed)].filter(Boolean),
        ],
        proposal,
        data: { file: rule.source, line: rule.line, old },
    })!;
}

/** A person's yes: that rule, and nothing else in its file, says the new words, for them to review and commit. */
export function wordingAnswered(cwd: string, question: Question, given: { answer: 'yes' | 'no' }): string | undefined {
    if (given.answer !== 'yes') return undefined;
    const { file, line, old } = question.data as { file: string; line?: number; old: string };
    const at = path.join(cwd, file);
    const text = readText(at);
    const now = text === undefined ? undefined : reword(file, text, old, question.proposal!, line);
    if (!now) {
        withdrawQuestion(cwd, 'wording', question.key);
        throw new Error(`${file} no longer says what this question was about, so nothing was changed and the question is withdrawn.`);
    }
    const reason = notOurs(cwd, file);
    if (reason) throw new Error(reason);
    // The new words are the person's answer, not their correction of something the agent wrote in that file.
    captureHumanEdits(cwd);
    fs.writeFileSync(at, now.text);
    recordAfterAgentCommit(cwd);
    rememberWording(cwd, 'reworded', { rule: question.key, now: now.after.id });
    const copy = readRepoRules(cwd).find(rule => rule.text === now.before.text);
    return `${ruleWhere(now.after)} says it now. The change is in ${cwd}, not committed: review it and commit it.${copy ? ` ${ruleWhere(copy)} still has the old words.` : ''}`;
}
