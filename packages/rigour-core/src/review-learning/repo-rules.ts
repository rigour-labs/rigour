/**
 * Repository rules that apply to a change.
 *
 * A team's real engineering rules usually live in its agent rules files
 * (AGENTS.md, CLAUDE.md, REVIEW.md, Cursor rules, Copilot instructions), not in PR
 * threads: "migrations are append-only", "every send goes through
 * deliverOrder()". An agent loads the whole file and skims it; the reviewer
 * is better served by the few rules that name a file or identifier the
 * change actually touches.
 */
import path from 'path';
import crypto from 'crypto';
import { isSpecific, meaningfulWords } from './lessons.js';
import { ruleSource } from './rule-source.js';
import { isOrder } from '../rules/rule-strength.js';
import { modesFor, type RuleMode } from '../rules/rule-settings.js';
import micromatch from 'micromatch';

const RULE_FILES = ['AGENTS.md', 'CLAUDE.md', 'REVIEW.md', '.github/copilot-instructions.md'];
/** The rules files a folder below the root may hold: its rules apply to that folder. */
const NESTED_RULE_FILES = ['AGENTS.md', 'CLAUDE.md', 'REVIEW.md'];
const RULE_DIRS = ['.cursor/rules'];
const MAX_RULES = 5;
/** A paragraph that continues the rule before it (its reason, how to apply it, an example) rather than a rule of its own. */
const CONTINUES = /^\**\s*(why|how to apply|example|examples|evidence|exception|exceptions|fix|note)\b\s*:?\**\s*:?/i;
/** Words that make a short line a rule at all, rather than prose. Whether the rule is an order is isOrder (rules/rule-strength.ts). */
const REQUIREMENT = /\b(must|never|always|only|every|do not|don't|forbidden|required|non-negotiable)\b/i;

export interface RepoRule {
    /** Stable across runs: the source file and the rule's words. */
    id: string;
    source: string;
    text: string;
    /** Paths the rule names (files or directories). */
    paths: string[];
    /** Where the rule applies: the folder of the nested rules file it came from (`services/billing/`); the whole repository when absent. */
    scope?: string;
    /** Identifiers the rule names. */
    symbols: string[];
    /** A break can block: the rule is worded as an order and no one set it lower, or a person set it to stop. Guidance otherwise: a break is shown. */
    requirement: boolean;
    /** What a break does (rules/rule-settings.ts): `stop` when `requirement`, else `warn`; `off` rules are never served. */
    mode?: RuleMode;
    /** A person set the mode; otherwise it follows from the rule's wording. */
    chosen?: true;
    /** The headings the rule sits under, below the file's title: what part of the code it may be for. */
    headings?: string[];
    /** The files a Cursor rule file says its rules are for (its `globs`). */
    globs?: string[];
    /** The line in its source the rule starts on, for pointing at the full rule. */
    line?: number;
}

/** A file named without its folder (`package.json`, `rigour.yml`): any file of that name. A call such as `console.log` is no file. */
const FILE_NAME = /`(\.?[\w-][\w.-]*\.(?:jsonc?|ya?ml|toml|lock|mdx?|[cm]?[jt]sx?|py|go|rs|rb|java|kts?|cs|php|swift|sql|s?css|html|sh|svelte|vue|astro|xml|ini|cfg|env))`/g;

/** The most rule files read, imports included: a loop or a sprawling import tree stops here. */
const MAX_RULE_SOURCES = 50;

/** Folders of someone else's code a repository carries: a rules file in one is that project's, not this team's. */
export const VENDORED = /(^|\/)(vendor|vendors|third_party|third-party|node_modules|bower_components|external|externals)\//;

/**
 * Every rule file of the repository: the root ones (REVIEW.md, the file many teams keep review rules in, among them), the
 * AGENTS.md, CLAUDE.md and REVIEW.md files in folders below it (outside
 * vendored folders), the rule directories, and every file a rule file imports with an `@path` line (relative to the
 * importing file, inside the repository). A judge does not load these by itself; this is how the repository's rules
 * reach it. A nested file's rules apply to its own folder only, and so do the rules of the files it imports.
 */
export function readRepoRules(cwd: string, ref?: string): RepoRule[] {
    return readAllRepoRules(cwd, ref).filter(rule => rule.mode !== 'off');
}

/** The same, with the rules a person turned off: for listing and setting them, never for checking a change. */
export function readAllRepoRules(cwd: string, ref?: string): RepoRule[] {
    const rules = rulesAsWritten(cwd, ref);
    const modes = modesFor(cwd, ref, new Set(rules.filter(r => r.requirement).map(r => r.id)), rules.length > 0);
    return rules.map(rule => {
        const chosen = modes.get(rule.id);
        const mode = chosen ?? (rule.requirement ? 'stop' : 'warn');
        return { ...rule, requirement: mode === 'stop', mode, ...(chosen ? { chosen: true as const } : {}) };
    });
}

/** Every rule as its file words it, before anyone's setting. */
function rulesAsWritten(cwd: string, ref?: string): RepoRule[] {
    const source = ruleSource(cwd, ref);
    const queue: Array<{ file: string; scope?: string }> = [
        ...RULE_FILES.filter(f => source.read(f) !== undefined).map(file => ({ file })),
        ...source.nested(NESTED_RULE_FILES).filter(f => !VENDORED.test(f)).map(file => ({ file, scope: `${path.posix.dirname(file)}/` })),
        ...RULE_DIRS.flatMap(dir => source.list(dir)).map(file => ({ file })),
    ];
    const read = new Set<string>();
    const rules: RepoRule[] = [];
    while (queue.length && read.size < MAX_RULE_SOURCES) {
        const { file, scope } = queue.shift()!;
        // The same file imported from two places is read once, with the scope it was first reached with: a root import first.
        if (read.has(file)) continue;
        read.add(file);
        const text = source.read(file);
        if (text === undefined) continue;
        rules.push(...rulesIn(file, text).map(rule => ({ ...rule, ...(scope ? { scope } : {}) })));
        for (const m of text.matchAll(/^@(\S+)\s*$/gm)) {
            const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), m[1].replace(/^\.\//, '')));
            if (target.startsWith('..') || path.isAbsolute(m[1]) || m[1].startsWith('~') || source.read(target) === undefined) continue;
            // Root imports go to the front, so a file both a root and a nested file import keeps the repository-wide scope.
            if (scope) queue.push({ file: target, scope });
            else queue.unshift({ file: target });
        }
    }
    return once(rules);
}

/** The rules one file holds, whatever folder it is for. */
export function rulesIn(file: string, text: string): RepoRule[] {
    const { body, globs } = frontmatter(file, text);
    return splitRules(file, body).map(rule => ({ ...rule, ...(globs ? { globs } : {}) }));
}

/** Each rule once: a CLAUDE.md that links to or repeats its AGENTS.md says the same thing about the same folder. */
function once(rules: RepoRule[]): RepoRule[] {
    const seen = new Set<string>();
    return rules.filter(rule => {
        const key = `${rule.scope ?? ''}\u0000${rule.text}`;
        return !seen.has(key) && !!seen.add(key);
    });
}

/**
 * A Cursor rule file's settings, taken off its rules (blank lines keep the line numbers): `globs` says which files the
 * rules are for, unless `alwaysApply` says every one. Any other file is all rules.
 */
function frontmatter(file: string, text: string): { body: string; globs?: string[] } {
    const block = /\.mdc?$/.test(file) ? /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?=\r?\n|$)/.exec(text) : null;
    if (!block) return { body: text };
    const body = '\n'.repeat(block[0].split('\n').length - 1) + text.slice(block[0].length);
    const listed = /^globs:[ \t]*(.*(?:\r?\n[ \t]+-.*)*)$/m.exec(block[1])?.[1] ?? '';
    const globs = listed.replace(/^[ \t]*-/gm, ',').split(/[,\n[\]]/).map(g => g.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
    return { body, ...(globs.length && !/^alwaysApply:[ \t]*true/m.test(block[1]) ? { globs } : {}) };
}

/** An open fenced code block: its marker (``` or ~~~, three or more) and how far it is indented. */
interface OpenFence { marker: string; indent: number }

/**
 * A line that opens a fence: three or more backticks or tildes followed by nothing but an info string, which for a
 * backtick fence holds no backtick (so a paragraph's inline ```code``` opens nothing).
 */
function opensFence(line: string): OpenFence | undefined {
    const m = /^(\s*)(`{3,}|~{3,})(.*)$/.exec(line);
    if (!m || (m[2][0] === '`' && m[3].includes('`'))) return undefined;
    return { marker: m[2], indent: columns(m[1]) };
}

/** How many columns leading whitespace takes, as Markdown counts them: a tab to the next multiple of four. */
function columns(whitespace: string): number {
    let width = 0;
    for (const ch of whitespace) width = ch === '\t' ? width + 4 - (width % 4) : width + 1;
    return width;
}

/** A line that closes `fence`: the same character, at least as many, and nothing after it (a ~~~ never closes a ``` fence). */
function closesFence(line: string, fence: OpenFence): boolean {
    const m = /^\s*(`{3,}|~{3,})\s*$/.exec(line);
    return !!m && m[1][0] === fence.marker[0] && m[1].length >= fence.marker.length;
}

/** A top-level list item: a bullet or a numbered item (`1.`, `2)`). Each is a rule of its own. */
const ITEM = /^(?:[-*]|\d+[.)])\s+/;
/** A rule is at least this long; a shorter list item is a part of the sentence that introduces its list... */
const MIN_RULE_CHARS = 40;
/** ...unless it is a short rule of its own: three words or more, worded as a requirement or naming code (`timeout=`). */
const MIN_SHORT_RULE_WORDS = 3;

/** Whether a block is a rule by itself: long enough, or a short imperative ("Always pass timeout= to get_json."). */
function standsAlone(text: string): boolean {
    if (text.length >= MIN_RULE_CHARS) return true;
    if (text.split(/\s+/).filter(Boolean).length < MIN_SHORT_RULE_WORDS) return false;
    return REQUIREMENT.test(text) || /`[^`]+`/.test(text) || /^(?:use|pass|prefer|avoid|call|run|keep|add|write|return|wrap|check|set)\b.*(?:\w_\w|\w=|\w\(\)|\w\.\w)/i.test(text);
}
/** A lead-in that asks something of the reader ("must call one of these:") is a rule, not prose. */
const ASKS = new RegExp(`${REQUIREMENT.source}|\\bshould\\b`, 'i');

/**
 * One rule per top-level bullet, numbered item or paragraph; headings, import lines, fenced code blocks and table rows
 * are not rules. A paragraph
 * ending in a colon right before a list introduces it: when the items are too short to be rules alone ("withLock()"),
 * the lead-in and its items are one rule; when they are rules, the lead-in is a rule of its own only if it asks
 * something (must, never, should…), and otherwise it is prose ("The rules below:") and not a rule.
 */
export function splitRules(source: string, text: string): RepoRule[] {
    const parts: Array<{ text: string; item: boolean; line: number; headings: string[] }> = [];
    let trail: string[] = [];
    let current: string[] = [];
    let start = 0;
    let item = false;
    let fence: OpenFence | undefined;
    const flush = () => {
        const block = current.join(' ').replace(/\s+/g, ' ').trim();
        if (block) parts.push({ text: block, item, line: start, headings: trail.filter(Boolean) });
        current = [];
    };
    text.split('\n').forEach((line, i) => {
        // A fenced code block is an example, never a rule: its lines are skipped until the fence that closes it.
        if (fence) {
            if (closesFence(line, fence)) fence = undefined;
            return;
        }
        // Four spaces in, outside a list item, a ``` line is indented code, not a fence: it must not swallow what follows.
        const opened = opensFence(line);
        if (opened && (item || opened.indent < 4)) {
            // Indented under a list item, it is that rule's example: the rule goes on after it. Otherwise it ends the rule before it.
            if (!(item && opened.indent >= 2)) {
                flush();
                item = false;
            }
            fence = opened;
            return;
        }
        // A table row is reference, not a rule.
        if (/^\s*\|/.test(line) || /^\s*$/.test(line) || /^#{1,6}\s/.test(line) || /^@\S+$/.test(line.trim())) {
            flush();
            item = false;
            const heading = /^(#{1,6})\s+(.*)$/.exec(line);
            // The title (level 1) names the file; what is below it can narrow a rule to a part of the code.
            if (heading) trail = [...Array.from({ length: heading[1].length - 1 }, (_, n) => (n === 0 ? '' : trail[n] ?? '')), heading[1].length > 1 ? heading[2].trim() : ''];
        } else if (ITEM.test(line)) {
            flush();
            item = true;
            start = i + 1;
            current.push(line.replace(ITEM, ''));
        } else {
            if (!current.length) start = i + 1;
            current.push(line.trim());
        }
    });
    flush();
    const kept: Array<{ text: string; line: number; headings: string[] }> = [];
    for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        const leadIn = !part.item && part.text.endsWith(':') && !!parts[i + 1]?.item;
        if (!leadIn) {
            if (standsAlone(part.text)) kept.push(part);
            continue;
        }
        let j = i + 1;
        while (parts[j]?.item) j++;
        const items = parts.slice(i + 1, j);
        if (items.every(it => !standsAlone(it.text))) {
            kept.push({ text: `${part.text} ${items.map(it => it.text).join('; ')}`, line: part.line, headings: part.headings });
            i = j - 1;
        } else if (ASKS.test(part.text) && standsAlone(part.text)) {
            kept.push(part);
        }
    }
    const blocks = kept;
    // A "Why:" or "How to apply:" paragraph belongs to the rule above it: alone it is not checkable.
    const merged: typeof kept = [];
    for (const block of blocks) {
        if (CONTINUES.test(block.text) && merged.length) merged[merged.length - 1] = { ...merged[merged.length - 1], text: `${merged[merged.length - 1].text} ${block.text}` };
        else merged.push(block);
    }
    return merged.map(({ text: block, line, headings }) => ({
        id: crypto.createHash('sha256').update(`${source}\u0000${block.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()}`).digest('hex').slice(0, 10),
        source,
        // Whole: a rule cut mid-sentence is a garbled instruction. The brief serves an over-long one by its first sentence and line.
        text: block,
        line,
        requirement: isOrder(block),
        ...(headings.length ? { headings } : {}),
        paths: [...new Set([...[...block.matchAll(/`([\w@.~-]+\/[\w./@*-]*)`/g)].map(m => m[1].replace(/\*.*$/, '').replace(/^\.\//, '')), ...[...block.matchAll(FILE_NAME)].map(m => m[1])])].filter(Boolean),
        symbols: [...new Set([...block.matchAll(/`([A-Za-z_$][\w$]*)(?:\(\))?`/g)].map(m => m[1]))].filter(isSpecific),
    }));
}

/** Folders that hold most of a repository: naming one beside something narrower does not make every change the rule's business. */
const BROAD_FOLDER = /^(?:packages|apps|crates|modules|src|libs?|tests?|docs|examples|internal|templates|components)\/?$/;

/** "Every file in `src/`": the rule says itself that the whole folder is its business. */
const WHOLE_FOLDER = /\b(?:every|each|all|any|no)\b[^.`]{0,60}\b(?:in|under|inside|within)\s+`(?:\.\/)?([\w-]+)\//gi;

/** The paths that say which change a rule is about. */
export function placingPaths(rule: RepoRule): string[] {
    const whole = new Set([...rule.text.matchAll(WHOLE_FOLDER)].map(m => m[1]));
    const narrow = rule.paths.filter(p => !BROAD_FOLDER.test(p) || whole.has(p.replace(/\/$/, '')));
    return narrow.length || rule.symbols.length ? narrow : rule.paths;
}

/** Whether a path a rule names is `file` or a folder it is in; a bare file name is any file of that name. */
export const namesFile = (named: string, file: string): boolean => file === named || file.startsWith(named.endsWith('/') ? named : `${named}/`) || file.endsWith(`/${named}`);

/**
 * The rules most likely to apply to a change, most specific first: a rule naming a path the change
 * touches or an identifier in it ranks above one that only shares words with it (the change's paths
 * and added names, split into words), and a rule sharing fewer than two words is left out. Ranking,
 * not filtering: on a large change most rules share some words, so the judge decides applicability
 * rule by rule from the top `limit`.
 */
function rulesForChange(rules: RepoRule[], files: string[], symbols: Set<string>, limit = MAX_RULES, namedOnly = false): RepoRule[] {
    // A folder's own rules are served only when the change touches that folder: never checked, so never broken, elsewhere.
    rules = rules.filter(rule => (!rule.scope && !rule.globs) || files.some(f => ruleCovers(rule, f)));
    const changeWords = new Set([...files.flatMap(f => f.split(/[/._-]+/)), ...symbols].flatMap(meaningfulWords));
    const scored = rules.map(rule => {
        const pathHits = (namedOnly ? placingPaths(rule) : rule.paths).filter(p => files.some(f => namesFile(p, f))).length;
        const symbolHits = rule.symbols.filter(s => symbols.has(s)).length;
        const shared = new Set(meaningfulWords(rule.text).filter(w => changeWords.has(w))).size;
        return { rule, named: 3 * pathHits + 2 * symbolHits, shared };
    });
    return scored.filter(s => s.named > 0 || (!namedOnly && s.shared >= 2)).sort((a, b) => b.named - a.named || b.shared - a.shared).slice(0, limit).map(s => s.rule);
}

/** Whether a rule's own scope takes in `file`: its nested rules file's folder, its Cursor `globs`; every file without either. */
export function ruleCovers(rule: RepoRule, file: string): boolean {
    if (rule.scope && !file.startsWith(rule.scope)) return false;
    return !rule.globs || micromatch.isMatch(file, rule.globs, { dot: true, matchBase: true });
}

export function rulesSection(rules: RepoRule[]): string {
    if (rules.length === 0) return '';
    return `REPOSITORY RULES THAT APPLY (from this repository's own rules files; check the change follows each):\n${rules.map(r => `- [${r.source}] ${r.text}`).join('\n')}`;
}

/** Which rules a reader serves: read at `ref` (an independent review's trusted base), and only those `keep` keeps. */
export interface RuleChoice { ref?: string; keep?: (rule: RepoRule) => boolean }

/**
 * The rules that apply to a diff's changed files and added identifiers, the top `limit`. `namedOnly`: only rules that
 * name a path or identifier the change touches (a briefing has no code to judge applicability against, so a rule that
 * merely shares words with a large change is noise there). `choice.keep` filters before the top `limit` is taken.
 */
export function rulesForDiff(cwd: string, diff: string, enabled = false, limit = MAX_RULES, namedOnly = false, choice: RuleChoice = {}): RepoRule[] {
    if (!enabled) return [];
    const files = [...diff.matchAll(/^\+\+\+ b\/(.+)$/gm)].map(m => m[1].trim());
    const added = diff.split('\n').filter(line => line.startsWith('+') && !line.startsWith('+++')).join('\n');
    const rules = readRepoRules(cwd, choice.ref).filter(rule => !choice.keep || choice.keep(rule));
    return rulesForChange(rules, files, new Set(added.match(/[A-Za-z_$][\w$]*/g) ?? []), limit, namedOnly);
}
