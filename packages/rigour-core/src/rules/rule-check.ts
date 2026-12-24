/**
 * The written rules that can stop work, checked against a change without a model reviewer. Two ways, and the result says
 * which: a rule that bans something in so many words is read against the added lines (rule-words.ts), and one that names
 * what the change touches but needs judgement is asked of the agent that wrote it (rule-answers.ts). A rule neither way
 * settled is `not-checked`, and every review says so: a rule nobody looked at is never reported as kept.
 */
import fs from 'fs';
import path from 'path';
import type { Config, Failure } from '../types/index.js';
import { namesFile, placingPaths, readAllRepoRules, readRepoRules, ruleCovers, type RepoRule } from '../review-learning/repo-rules.js';
import { addedLines, parseDiff, removedByFile, type AddedLine } from '../utils/diff.js';
import { findingKey } from '../review/quiet.js';
import { baseRef } from './person-state.js';
import { answersFor, rememberQuestions, type RuleAnswer } from './rule-answers.js';
import { breakOf, countedOverrides, rememberBreaks, type RuleBreak, type RuleOverride } from './rule-overrides.js';
import { readWordings } from './wording-state.js';
import { breaksIn, howChecked, isCodeFile, readBans, type Ban } from './rule-words.js';

export const TEAM_RULE = 'team-rule';

export type RuleState =
    /** The change breaks it: by its words, or by the agent's own answer. */
    | 'broken'
    /** Broken, and a person accepted it with a reason. */
    | 'overridden'
    /** It bans something by name, and no added line has it. */
    | 'no-break-found'
    /** The agent that wrote the change says it kept it, with a line to show for it. */
    | 'agent-says-kept'
    | 'agent-says-not-applicable'
    /** It applies, and nothing has looked. */
    | 'not-checked';

export interface RuleStatus {
    id: string;
    source: string;
    line?: number;
    text: string;
    /** The heading it sits under, below the file's title. */
    under?: string;
    /** A break of it stops the work; otherwise it is only said. */
    stops: boolean;
    state: RuleState;
    /** The changed files the rule is about. */
    files: string[];
    /** Where the break or the agent's quoted line is, and what the agent or the person said. */
    at?: string;
    said?: string;
}

export interface RuleCheckInput {
    cwd: string;
    config: Config;
    diff: string;
    /** The files under review (generated ones left out). */
    files: string[];
    /** Rules, settings and overrides as of this commit, never as the change left them. */
    trustedRef?: string;
    /** The person's own working copy: an agent's answers count, and what is found and asked is kept for the answer or the override. */
    own: boolean;
}

export interface RuleCheck {
    failures: Failure[];
    rules: RuleStatus[];
    /** Rules that stop work and say too little of where they apply (no file or code, or only a folder like `src/` in passing) to tell whether this change is their business. */
    unplaced: number;
    /** Must rules the base has and this checkout no longer does: the change took them out or reworded them, which a person should see. */
    dropped?: Array<{ source: string; line?: number; text: string }>;
}

interface Change { files: string[]; added: Map<string, AddedLine[]>; names: Map<string, Set<string>>; moved: Map<string, string[]> }

const words = (text: string) => new Set(text.match(/[A-Za-z_$][\w$]*/g) ?? []);

/** What the change adds, by file. A line it took out somewhere and put back is moved code: whatever it breaks, it broke before, where the rule held there too. */
function changeOf(diff: string, files: string[]): Change {
    const reviewed = new Set(files);
    const added = new Map<string, AddedLine[]>(files.map(f => [f, []]));
    for (const line of addedLines(diff)) if (reviewed.has(line.file)) added.get(line.file)!.push(line);
    const moved = new Map<string, string[]>();
    for (const [file, blocks] of Object.entries(removedByFile(diff))) {
        for (const text of blocks.flatMap(b => b.text).map(t => t.trim()).filter(Boolean)) moved.set(text, [...(moved.get(text) ?? []), file]);
    }
    return { files, added, moved, names: new Map([...added].map(([file, lines]) => [file, words(lines.map(l => l.text).join('\n'))])) };
}

const fresh = (rule: RepoRule, change: Change, file: string) => change.added.get(file)!.filter(l => !change.moved.get(l.text.trim())?.some(from => from === file || ruleCovers(rule, from)));

/** The changed files a rule is about: those it names, and those whose added lines use what it names; all it covers when a person set it to stop and it names nothing. */
function filesFor(rule: RepoRule, change: Change): string[] {
    const covered = change.files.filter(file => ruleCovers(rule, file) && change.added.get(file)!.length > 0);
    if (rule.paths.length === 0 && rule.symbols.length === 0) return rule.chosen ? covered.filter(isCodeFile) : [];
    const paths = placingPaths(rule);
    const named = (file: string) => paths.some(p => namesFile(p, file));
    return covered.filter(file => named(file) || (isCodeFile(file) && rule.symbols.some(s => change.names.get(file)!.has(s))));
}

const oneLine = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`);
export const ruleWhere = (rule: { source: string; line?: number }) => `${rule.source}${rule.line ? `:${rule.line}` : ''}`;

function failureOf(rule: RepoRule, at: { file: string; line: number; code: string }, why: string): Failure {
    return {
        id: TEAM_RULE,
        title: `Breaks a rule your team wrote: ${oneLine(rule.text, 140)}`,
        details: `${ruleWhere(rule)} says: ${rule.text}\n${why}\nThe line: ${at.code.trim()}`,
        keyDetails: `${rule.id}\u0000${at.code.trim().replace(/\s+/g, ' ')}`,
        severity: 'high',
        provenance: 'traditional',
        // A rule that only warns is a note whoever finds it broken.
        ...(rule.requirement ? { certainty: 'proven' as const } : { certainty: 'likely' as const, advisory: true }),
        files: [at.file],
        line: at.line,
        hint: rule.requirement ? 'Follow the rule. If it is right to break it here, only a person can accept it, with a reason.' : 'Follow the rule, or say why not.',
    };
}

function byWords(rule: RepoRule, bans: Ban[], change: Change): Array<{ failure: Failure; code: string }> {
    const covered = change.files.filter(file => ruleCovers(rule, file));
    return covered.flatMap(file => bans.flatMap(ban => breaksIn(ban, file, ban.kind === 'path' ? change.added.get(file)! : fresh(rule, change, file)).map(({ line, text }) => ({
        code: text,
        failure: failureOf(rule, { file, line, code: text }, ban.kind === 'path' ? `The change includes ${file}.` : `The change adds \`${ban.name}\`.`),
    }))));
}

function lineAt(cwd: string, file: string, line: number): string {
    try {
        return fs.readFileSync(path.join(cwd, file), 'utf8').split('\n')[line - 1] ?? '';
    } catch {
        return '';
    }
}

/** One rule's result, before a person's overrides. */
interface Found { rule: RepoRule; status: RuleStatus; broken: Array<{ failure: Failure; code: string }> }

function status(rule: RepoRule, state: RuleState, files: string[], more: Partial<RuleStatus> = {}): RuleStatus {
    return { id: rule.id, source: rule.source, ...(rule.line ? { line: rule.line } : {}), text: rule.text, ...(rule.headings?.length ? { under: rule.headings.join(' > ') } : {}), stops: rule.requirement, state, files, ...more };
}

function answered(cwd: string, rule: RepoRule, files: string[], answer: RuleAnswer | undefined): Found {
    if (!answer) return { rule, broken: [], status: status(rule, 'not-checked', files) };
    const at = answer.file ? `${answer.file}:${answer.line}` : undefined;
    const more = { ...(at ? { at } : {}), said: answer.note };
    if (answer.verdict !== 'broken') return { rule, broken: [], status: status(rule, answer.verdict === 'kept' ? 'agent-says-kept' : 'agent-says-not-applicable', files, more) };
    const code = lineAt(cwd, answer.file!, answer.line!);
    return { rule, status: status(rule, 'broken', files, more), broken: [{ code, failure: failureOf(rule, { file: answer.file!, line: answer.line!, code }, `The agent that wrote it says it breaks the rule: ${answer.note}`) }] };
}

function checkRule(input: RuleCheckInput, rule: RepoRule, change: Change, answer: ReturnType<typeof answersFor> | undefined): Found | undefined {
    const { bans, complete } = readBans(rule);
    const broken = byWords(rule, bans, change);
    if (broken.length) {
        const files = [...new Set(broken.map(b => b.failure.files![0]))];
        return { rule, broken, status: status(rule, 'broken', files, { at: `${files[0]}:${broken[0].failure.line}` }) };
    }
    // A rule that only warns is never asked about: an agent held to answer advice stops reading the questions.
    if (!rule.requirement) return undefined;
    if (complete) {
        const files = change.files.filter(file => ruleCovers(rule, file) && isCodeFile(file));
        return files.length ? { rule, broken: [], status: status(rule, 'no-break-found', files) } : undefined;
    }
    const files = filesFor(rule, change);
    return files.length ? answered(input.cwd, rule, files, answer?.(rule.id, files)) : undefined;
}

/** Takes a person's accepted breaks out of what blocks; a rule with no other break left reads `overridden`. */
function withOverrides(found: Found[], accepted: Map<string, RuleOverride>): Pick<RuleCheck, 'failures' | 'rules'> {
    const failures: Failure[] = [];
    const rules = found.map(({ status: s, broken }) => {
        const open = broken.filter(b => !accepted.has(findingKey(b.failure)));
        failures.push(...open.map(b => b.failure));
        if (broken.length === 0 || open.length > 0) return s;
        const by = accepted.get(findingKey(broken[0].failure))!;
        return { ...s, state: 'overridden' as const, said: `${by.by}: ${by.reason}` };
    });
    return { failures, rules };
}

/** Whether a rule is one this change may break, with nothing in it to say so: it names no file or code, or only a broad folder the change is in. */
function tooGeneral(rule: RepoRule, change: Change): boolean {
    const covered = change.files.filter(f => ruleCovers(rule, f));
    return howChecked(rule) === 'nothing' ? covered.length > 0 : covered.some(f => rule.paths.some(p => namesFile(p, f)));
}

/** Checks the change against the team's written rules (`gates.team_rules`). */
export function checkRules(input: RuleCheckInput): RuleCheck {
    if (input.config.gates.team_rules?.enabled === false || input.files.length === 0) return { failures: [], rules: [], unplaced: 0 };
    const change = changeOf(input.diff, input.files);
    const rules = readRepoRules(input.cwd, input.trustedRef);
    if (rules.length === 0) return { failures: [], rules: [], unplaced: 0 };
    const answer = input.own ? answersFor(input.cwd) : undefined;
    const found = rules.map(rule => checkRule(input, rule, change, answer)).filter((f): f is Found => !!f);
    const checked = withOverrides(found, countedOverrides(input.cwd, input.trustedRef));
    if (input.own) keep(input.cwd, found, checked.rules);
    return { ...checked, unplaced: rules.filter(r => r.requirement && tooGeneral(r, change) && !checked.rules.some(s => s.id === r.id)).length };
}

/** A rule file the change edits, by name: only then is the base read a second time. */
const RULES_IN = /(^|\/)(AGENTS|CLAUDE|REVIEW)\.md$|^\.github\/copilot-instructions\.md$|^\.cursor\/rules\//;

/**
 * The must rules this change takes out: an agent that deletes a rule to get past it passes here, so the review says it
 * did. One a person had reworded (rule-wording.ts) is there still, under its new words.
 */
export function droppedRules(cwd: string, diff: string): NonNullable<RuleCheck['dropped']> {
    if (![...diff.matchAll(/^--- a\/(.+)$/gm)].some(m => RULES_IN.test(m[1].trim()))) return [];
    const now = new Set(readAllRepoRules(cwd).map(r => r.id));
    const reworded = new Map(readWordings(cwd).reworded.map(r => [r.rule, r.now]));
    return readRepoRules(cwd, baseRef(cwd)).filter(r => r.requirement && !now.has(r.id) && !now.has(reworded.get(r.id) ?? '')).map(({ source, line, text }) => ({ source, ...(line ? { line } : {}), text }));
}

/**
 * One edited file against the rules that ban something by name, as the edit hook reads it: the file before and after,
 * no git diff and no question asked (those wait for the finish, when the change is whole).
 */
export function editBreaks(cwd: string, config: Config, file: string, before: string, after: string): Array<{ stops: boolean; message: string; line: number }> {
    if (config.gates.team_rules?.enabled === false || !isCodeFile(file)) return [];
    const had = new Set(before.split('\n').map(line => line.trim()));
    const added = after.split('\n').map((text, i) => ({ file, line: i + 1, text })).filter(l => !had.has(l.text.trim()));
    if (added.length === 0) return [];
    const change: Change = { files: [file], added: new Map([[file, added]]), names: new Map(), moved: new Map() };
    const found = readRepoRules(cwd).map((rule): Found => ({ rule, broken: byWords(rule, readBans(rule).bans.filter(ban => ban.kind !== 'path'), change), status: status(rule, 'broken', [file]) })).filter(f => f.broken.length > 0);
    if (found.length === 0) return [];
    return withOverrides(found, countedOverrides(cwd)).failures.map(f => ({ stops: !f.advisory, line: f.line!, message: `${f.title} (${f.details.split(' says: ')[0]}). ${f.hint}` }));
}

/** What a rule would have done to one change: found it broken by its words, had its agent asked, or nothing. */
export function onChange(rule: RepoRule, diff: string): 'broken' | 'asked' | undefined {
    const change = changeOf(diff, Object.keys(parseDiff(diff)));
    const { bans, complete } = readBans(rule);
    if (byWords(rule, bans, change).length) return 'broken';
    return !complete && filesFor(rule, change).length ? 'asked' : undefined;
}

/** What the answer or the override that follows needs to know: kept for this machine only, and never able to fail a review. */
function keep(cwd: string, found: Found[], rules: RuleStatus[]): void {
    try {
        const breaks: RuleBreak[] = found.filter(f => f.rule.requirement).flatMap(f => f.broken.map(b => breakOf(b.failure, f.rule, b.code.trim())));
        rememberBreaks(cwd, breaks);
        rememberQuestions(cwd, rules.filter(r => r.state === 'not-checked').map(r => ({ rule: r.id, text: r.text, source: ruleWhere(r), files: r.files })));
    } catch {
        // a home that cannot be written: the review still says what it found
    }
}
