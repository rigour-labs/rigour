/**
 * Keep each written order through the change check. Literal bans and code checks run locally.
 * The read-only reviewer can resolve the remaining questions. A writer's own answer stays attributed.
 */
import { matchLessons } from '../review-learning/lessons.js';
import { activeLessons, lessonOrder } from '../review-learning/team-lessons.js';
import { reachesFile } from '../review-learning/lesson-reach.js';
import { inspectCode, type RuleIssue } from './code-rules.js';
import { judgeRules } from './rule-judgement.js';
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
import { breaksIn, codeChecks, howChecked, isCodeFile, pushOnlyRule, readBans, type Ban } from './rule-words.js';

export const TEAM_RULE = 'team-rule';

export type RuleState =
    /** The change breaks it: by its words, or by the agent's own answer. */
    | 'broken'
    /** Broken, and a person accepted it with a reason. */
    | 'overridden'
    /** A local check examined the change and found no break. */
    | 'no-break-found'
    | 'reviewer-checked'
    /** The agent that wrote the change says it kept it, with a line to show for it. */
    | 'agent-says-kept'
    | 'agent-says-not-applicable'
    /** No check established whether this change follows it. */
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
    /** A focused model check supplied evidence on this diff. */
    reviewerChecked?: true;
    /** The changed files the rule is about. */
    files: string[];
    /** Where the break or the agent's quoted line is, and what the agent or the person said. */
    at?: string;
    said?: string;
}

/** A writer can explain what it did, but its own claim is not independent evidence. */
export function needsRuleCheck(rule: RuleStatus): boolean {
    return rule.stops && (rule.state === 'not-checked' || rule.state.startsWith('agent-says-'));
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
    covered?: Array<{ lessonId: string }>;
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
    // An omitted required helper cannot be found by looking for its own name.
    if (rule.requirement && !rule.paths.length && /\b(?:always|must)\s+(?:use|call|import|wrap|pass|invoke)\b/i.test(rule.text)) {
        return covered.filter(isCodeFile);
    }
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
    const alternative = /(?:^|[.!]\s+)(?:use|call|prefer)\s+(`[^`]+`)/i.exec(rule.text)?.[1];
    return covered.flatMap(file => bans.flatMap(ban => breaksIn(ban, file, ban.kind === 'path' ? change.added.get(file)! : fresh(rule, change, file)).map(({ line, text }) => ({
        code: text,
        failure: { ...failureOf(rule, { file, line, code: text }, ban.kind === 'path' ? `The change includes ${file}.` : `The change adds \`${ban.name}\`.`),
            ...(alternative && ban.kind === 'code' ? { hint: 'Replace ' + ban.name + ' with ' + alternative + ' on this line.' } : {}) },
    }))));
}

function lineAt(cwd: string, file: string, line: number): string {
    try {
        return fs.readFileSync(path.join(cwd, file), 'utf8').split('\n')[line - 1] ?? '';
    } catch {
        return '';
    }
}

function issueOf(rule: RepoRule, issue: RuleIssue, reason = issue.fix) {
    const failure = failureOf(rule, { ...issue, code: issue.text }, reason);
    failure.hint = issue.fix;
    return { code: issue.text, failure };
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
    const { bans, complete, requiredCall } = readBans(rule);
    const broken = byWords(rule, bans, change);
    const checks = rule.requirement ? codeChecks(rule) : [];
    const targets = checks.length || (requiredCall && rule.requirement && !broken.length) ? change.files.filter(file => ruleCovers(rule, file) && isCodeFile(file)) : [];
    let checked = targets.length > 0;
    for (const file of targets) {
        const result = inspectCode(input.cwd, file, fresh(rule, change, file), checks, requiredCall);
        if (!result.complete) checked = false;
        broken.push(...result.issues.map(issue => issueOf(rule, issue)));
    }
    if (broken.length) {
        const files = [...new Set(broken.map(b => b.failure.files![0]))];
        return { rule, broken, status: status(rule, 'broken', files, { at: `${files[0]}:${broken[0].failure.line}` }) };
    }
    // A rule that only warns is never asked about: an agent held to answer advice stops reading the questions.
    if (!rule.requirement) return undefined;
    if (complete || checked) {
        const files = change.files.filter(file => ruleCovers(rule, file) && isCodeFile(file));
        return files.length ? { rule, broken: [], status: status(rule, 'no-break-found', files) } : undefined;
    }
    const files = targets.length ? targets : filesFor(rule, change);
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

function collect(input: RuleCheckInput, removed: RepoRule[] = []) {
    const found: Found[] = [];
    const unplaced: Found[] = [];
    if (input.config.gates.team_rules?.enabled === false || input.files.length === 0) return { found, unplaced };
    const change = changeOf(input.diff, input.files);
    const answer = input.own ? answersFor(input.cwd) : undefined;
    for (const rule of [...readRepoRules(input.cwd, input.trustedRef), ...removed]) {
        if (pushOnlyRule(rule)) continue;
        const result = checkRule(input, rule, change, answer);
        if (result) found.push(result);
        else if (rule.requirement && tooGeneral(rule, change)) {
            const files = change.files.filter(file => ruleCovers(rule, file));
            unplaced.push({ rule, status: status(rule, 'not-checked', files), broken: [] });
        }
    }
    // Confirmed orders use the same checks and overrides, confined to the reach a person gave them.
    const covered = new Set(input.covered?.map(c => c.lessonId));
    for (const lesson of activeLessons(input.cwd, input.config.gates.deep?.review_lessons)) {
        if (!lessonOrder(lesson) || covered.has(lesson.id) || pushOnlyRule(lesson)) continue;
        const files = change.files.filter(file => isCodeFile(file) && reachesFile(lesson, file));
        if (!files.length || found.some(f => f.rule.text === lesson.text && files.every(file => ruleCovers(f.rule, file)))) continue;
        const rule: RepoRule = {
            id: lesson.id, source: 'lesson:' + lesson.id, text: lesson.text, requirement: true,
            chosen: true, paths: [], symbols: [],
        };
        // A file can hold unrelated work. Match the replacement to the same topic as the brief,
        // but always check the literal ban and direct uses of the required call.
        const { requiredCall, bans } = readBans(rule);
        const targets = requiredCall && !lesson.scope ? files.filter(file => {
            const symbols = change.names.get(file)!;
            return symbols.has(requiredCall.helper) || symbols.has(requiredCall.argument)
                || matchLessons([lesson], { files: [file], symbols }).length > 0
                || byWords(rule, bans, { ...change, files: [file] }).length > 0;
        }) : files;
        if (!targets.length) continue;
        const result = checkRule(input, rule, { ...change, files: targets }, answer);
        if (result) found.push(result);
    }
    return { found, unplaced };
}

function finish(input: RuleCheckInput, found: Found[], unplaced: number): RuleCheck {
    if (!found.length && !unplaced) return { failures: [], rules: [], unplaced: 0 };
    const checked = withOverrides(found, countedOverrides(input.cwd, input.trustedRef));
    if (input.own) keep(input.cwd, found, checked.rules);
    return { ...checked, unplaced };
}

export function checkRules(input: RuleCheckInput, removed: RepoRule[] = []): RuleCheck {
    const { found, unplaced } = collect(input, removed);
    return finish(input, found, unplaced.length);
}

/** An unresolved order goes directly to the reader of this diff, without ranking it again by shared words. */
export async function reviewRules(input: RuleCheckInput, removed: RepoRule[] = []): Promise<RuleCheck> {
    const { found, unplaced } = collect(input, removed);
    const all = [...found, ...unplaced];
    const pending = all.filter(f => needsRuleCheck(f.status));
    if (pending.length && input.own) {
        const answers = await judgeRules(input, pending.map(f => f.status));
        for (const f of pending) {
            const answer = answers.get(f.rule.id);
            if (!answer) continue;
            f.broken = answer.issues.map(issue => issueOf(f.rule, issue, answer.reason));
            const first = answer.issues[0];
            f.status = status(f.rule, first ? 'broken' : 'reviewer-checked', f.status.files, {
                reviewerChecked: true, said: answer.reason, ...(first ? { at: `${first.file}:${first.line}` } : {}),
            });
        }
    }
    return finish(input, all, 0);
}

/** A rule file the change edits, by name: only then is the base read a second time. */
const RULES_IN = /(^|\/)(AGENTS|CLAUDE|REVIEW)\.md$|^\.github\/copilot-instructions\.md$|^\.cursor\/rules\//;

/**
 * Keep enforcing the base's must rules even if this same change removes them.
 * A rule reworded by a person is still present under its new words.
 */
export function droppedRules(cwd: string, diff: string, base?: string): RepoRule[] {
    if (![...diff.matchAll(/^--- a\/(.+)$/gm)].some(m => RULES_IN.test(m[1].trim()))) return [];
    const now = new Set(readAllRepoRules(cwd).map(r => r.id));
    const reworded = new Map(readWordings(cwd).reworded.map(r => [r.rule, r.now]));
    return readRepoRules(cwd, base ?? baseRef(cwd)).filter(r => r.requirement && !now.has(r.id) && !now.has(reworded.get(r.id) ?? ''));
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
