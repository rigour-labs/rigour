/**
 * A person's word that a broken rule is right here, with the reason: this rule, this file, this line of code. Kept in
 * .rigour/rule-overrides.json to commit with the change, so the team sees who accepted what and why. A changed line is a
 * new break. Only a person's decision counts (person-state.ts): an entry an agent wrote in the file does nothing.
 */
import fs from 'fs';
import path from 'path';
import type { Failure } from '../types/index.js';
import { findingKey } from '../review/quiet.js';
import { readStateFile } from '../review/trusted-state.js';
import { withFileLock, writeJsonAtomic } from '../utils/file-lock.js';
import { sharedStateDir } from '../utils/local-state.js';
import { assertOwnRepository } from '../utils/profile.js';
import { atBase, readPersonState, ruleStateDir, updatePersonState } from './person-state.js';

export const RULE_OVERRIDES = path.join('.rigour', 'rule-overrides.json');
const MIN_REASON = 5;
/** The broken rules this machine reported last, newest last: an override is of one of them, never of a key typed in. */
const REPORTED = 'rule-breaks.json';
const REPORTED_KEPT = 500;

/** A broken rule as it was reported: what the person accepting it is shown, and what the override records. */
export interface RuleBreak { key: string; rule: string; text: string; source: string; file: string; line?: number; code: string }

export interface RuleOverride extends Omit<RuleBreak, 'line'> { reason: string; by: string; at: string }

function entriesIn(text: string | null): RuleOverride[] {
    try {
        const parsed = JSON.parse(text ?? '');
        return Array.isArray(parsed?.entries) ? parsed.entries.filter((e: Partial<RuleOverride> | null) => typeof e?.key === 'string') : [];
    } catch {
        return [];
    }
}

/** The overrides that count: at `ref` as that commit has them; in a working tree, those on its base and those a person made here. */
export function countedOverrides(cwd: string, ref?: string): Map<string, RuleOverride> {
    const here = entriesIn(readStateFile(cwd, RULE_OVERRIDES, ref));
    if (ref || here.length === 0) return new Map(here.map(e => [e.key, e]));
    const mine = new Set(readPersonState(cwd).overrides);
    let base: Set<string> | undefined;
    const onBase = (key: string) => (base ??= new Set(entriesIn(atBase(cwd, RULE_OVERRIDES)).map(e => e.key))).has(key);
    return new Map(here.filter(e => mine.has(e.key) || onBase(e.key)).map(e => [e.key, e]));
}

const reportedFile = (cwd: string) => path.join(ruleStateDir(cwd), REPORTED);

function readReported(cwd: string): RuleBreak[] {
    try {
        const read = JSON.parse(fs.readFileSync(reportedFile(cwd), 'utf8'));
        return Array.isArray(read) ? read : [];
    } catch {
        return [];
    }
}

/** Remembers broken rules as reported, for the person who may accept one. */
export function rememberBreaks(cwd: string, breaks: RuleBreak[]): void {
    if (breaks.length === 0 || !assertOwnRepository(cwd)) return;
    const file = reportedFile(cwd);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const keys = new Set(breaks.map(b => b.key));
    withFileLock(file, 'the list of broken rules', () => writeJsonAtomic(file, [...readReported(cwd).filter(b => !keys.has(b.key)), ...breaks].slice(-REPORTED_KEPT), 0o600));
}

/** The broken rule reported here under `key`, or undefined when the key is not a broken rule's. */
export function reportedBreak(cwd: string, key: string): RuleBreak | undefined {
    return readReported(cwd).find(b => b.key === key);
}

/** Records a person's override. The caller has made sure a person is deciding (a terminal of their own, or Studio). */
export function overrideRule(cwd: string, key: string, reason: string, by: string): RuleOverride {
    const broken = reportedBreak(cwd, key);
    if (!broken) throw new Error(`No broken rule with key ${key} was reported in this repository.`);
    if (reason.trim().length < MIN_REASON) throw new Error('Say in a few words why this is right here: the reason is kept with the override.');
    const { line: _line, ...kept } = broken;
    const entry: RuleOverride = { ...kept, reason: reason.trim(), by, at: new Date().toISOString() };
    const file = path.join(sharedStateDir(cwd), path.basename(RULE_OVERRIDES));
    const others = entriesIn(readStateFile(cwd, RULE_OVERRIDES)).filter(e => e.key !== key);
    writeJsonAtomic(file, { version: 1, entries: [...others, entry] });
    updatePersonState(cwd, state => { state.overrides = [...new Set([...state.overrides, key])]; });
    return entry;
}

export const breakOf = (failure: Failure, rule: { id: string; text: string; source: string }, code: string): RuleBreak =>
    ({ key: findingKey(failure), rule: rule.id, text: rule.text, source: rule.source, file: failure.files?.[0] ?? '', ...(failure.line ? { line: failure.line } : {}), code });
