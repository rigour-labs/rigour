/**
 * What a briefing can say on a repository Rigour has no record of: what the repository itself already holds. How it
 * builds and tests (its package scripts and package manager), its contributor and agent rules summarized as short
 * items, and, for the task's files, the files that usually change with them and the recent fixes that touched them.
 * Local and deterministic like the rest of the briefing: files and `git log`, no model, no network. Every item says
 * where it came from.
 */
import fs from 'fs';
import path from 'path';
import { readRepoRules, splitRules } from '../review-learning/repo-rules.js';
import { meaningfulWords } from '../review-learning/lessons.js';
import { coChanged, pastFixes, type HistoryCommit } from './repo-history.js';
import type { BriefingItem } from './briefing.js';

/** Contributor guides: read for their asks, after the agent rules files. */
const CONTRIBUTING_FILES = ['CONTRIBUTING.md', '.github/CONTRIBUTING.md', 'docs/CONTRIBUTING.md'];
/** Cursor's older single rules file, which readRepoRules does not read. */
const LEGACY_RULE_FILES = ['.cursorrules'];
/** A summarized rule is at most this long: a line an agent reads, not the paragraph. */
const SUMMARY_MAX_CHARS = 160;
/** Words that make a rule an ask, strongest first. "every" and "only" alone are not asks ("runs only in build mode"). */
const STRONG = /\b(must|never|always|do not|don't|required|forbidden|non-negotiable|mandatory)\b/i;
const MEDIUM = /\b(should|avoid|prefer|instead|make sure|ensure)\b/i;
const WEAK = /\bplease\b/i;

/**
 * How the repository builds and tests, from its own manifests: the package manager (packageManager, else the lockfile)
 * and the scripts named like build, test, lint, typecheck and format; the scripts of the package the task's files sit
 * in, when that is not the root; Cargo, Go, a Makefile's targets and pytest. Undefined when none is found.
 */
export function commandsItem(cwd: string, files: string[]): BriefingItem | undefined {
    const parts: string[] = [];
    const cites: string[] = [];
    const root = readJson(path.join(cwd, 'package.json'));
    if (root) {
        const { manager, from } = packageManager(cwd, root);
        const scripts = pickScripts(root.scripts);
        if (scripts.length) {
            parts.push(`Build and test with ${manager}: ${scripts.map(s => `\`${run(manager, s)}\``).join(', ')}.`);
            cites.push('package.json scripts', from);
        }
        const pkg = ownPackage(cwd, files);
        const own = pkg ? pickScripts(readJson(path.join(cwd, pkg, 'package.json'))?.scripts) : [];
        if (pkg && own.length) {
            parts.push(`In ${pkg}/, its own scripts: ${own.map(s => `\`${run(manager, s)}\``).join(', ')}.`);
            cites.push(`${pkg}/package.json`);
        }
    }
    if (exists(cwd, 'Cargo.toml')) { parts.push('Rust: `cargo build`, `cargo test`.'); cites.push('Cargo.toml'); }
    if (exists(cwd, 'go.mod')) { parts.push('Go: `go build ./...`, `go test ./...`.'); cites.push('go.mod'); }
    const make = makeTargets(cwd);
    if (make.length && !root) { parts.push(`Make: ${make.map(t => `\`make ${t}\``).join(', ')}.`); cites.push('Makefile'); }
    if (!root && /\bpytest\b/.test(read(cwd, 'pyproject.toml') ?? '')) { parts.push('Python tests: `pytest`.'); cites.push('pyproject.toml'); }
    if (!parts.length) return undefined;
    return { kind: 'commands', text: parts.join(' '), cite: [...new Set(cites)].join(', '), id: 'commands' };
}

/** The package manager and what said so: packageManager in package.json, else the lockfile; npm when neither does. */
function packageManager(cwd: string, manifest: Record<string, any>): { manager: string; from: string } {
    const declared = /^(pnpm|yarn|npm|bun)@/.exec(String(manifest.packageManager ?? ''))?.[1];
    if (declared) return { manager: declared, from: 'packageManager in package.json' };
    const locks: Array<[string, string]> = [['pnpm-lock.yaml', 'pnpm'], ['yarn.lock', 'yarn'], ['bun.lock', 'bun'], ['bun.lockb', 'bun'], ['package-lock.json', 'npm'], ['npm-shrinkwrap.json', 'npm']];
    const lock = locks.find(([file]) => exists(cwd, file));
    return lock ? { manager: lock[1], from: lock[0] } : { manager: 'npm', from: 'no lockfile, so npm' };
}

function run(manager: string, script: string): string {
    return manager === 'npm' && script === 'test' ? 'npm test' : `${manager} run ${script}`;
}

/** Script names a briefing gives, in this order: the ones an agent needs to check its own change. */
const SCRIPT_KINDS: RegExp[] = [/^build$/, /^test$/, /^(test[:-]unit|unit)$/, /^lint$/, /^(typecheck|type-check|check-types|types|tsc)$/, /^(format|fmt)$/, /^check$/];

function pickScripts(scripts: unknown): string[] {
    if (!scripts || typeof scripts !== 'object') return [];
    const names = Object.keys(scripts as object);
    return SCRIPT_KINDS.map(kind => names.find(n => kind.test(n))).filter((n): n is string => !!n);
}

/** The folder of the nearest package.json below the root that holds every one of the task's files, if any. */
function ownPackage(cwd: string, files: string[]): string | undefined {
    if (!files.length) return undefined;
    const nearest = (file: string): string | undefined => {
        for (let dir = path.posix.dirname(file); dir !== '.' && dir !== '/'; dir = path.posix.dirname(dir)) {
            if (exists(cwd, `${dir}/package.json`)) return dir;
        }
        return undefined;
    };
    const dirs = new Set(files.map(nearest));
    const [only] = [...dirs];
    return dirs.size === 1 ? only : undefined;
}

function makeTargets(cwd: string): string[] {
    const text = read(cwd, 'Makefile');
    if (!text) return [];
    const targets = new Set([...text.matchAll(/^([A-Za-z][\w-]*):/gm)].map(m => m[1]));
    return ['build', 'test', 'lint', 'check', 'fmt', 'format'].filter(t => targets.has(t));
}

/**
 * The repository's own rules for any task, summarized: from its agent rules files and contributor guides, the rules
 * that ask something (must, never, should, avoid…) or share words with the task, strongest and most relevant first,
 * each as the sentence that asks (at most SUMMARY_MAX_CHARS) and cited to its file and line. Rules already in the
 * briefing (`served`, by id), rules that name a path (briefed whole when the task touches it), rules that only say to
 * run a command the briefing already gives, and a folder's own rules for a task outside that folder are left out.
 */
export function guidanceItems(cwd: string, goal: string, files: string[], served: Set<string>, limit: number, commands = ''): BriefingItem[] {
    if (limit <= 0) return [];
    const agentRules = readRepoRules(cwd);
    const extra = [...LEGACY_RULE_FILES, ...CONTRIBUTING_FILES].flatMap(file => {
        const text = read(cwd, file);
        return text === undefined ? [] : splitRules(file, text);
    });
    const goalWords = new Set(meaningfulWords(goal));
    // A rule that only says to run a command the briefing already gives says nothing new.
    const given = new Set([...commands.matchAll(/`([^`]+)`/g)].map(m => m[1]));
    const scored = [...agentRules, ...extra]
        .filter(r => !served.has(`rule:${r.id}`))
        .filter(r => !r.scope || files.some(f => f.startsWith(r.scope!)))
        // A rule that names a path is about that path: briefed, whole, when the task touches it (rulesForDiff), never as advice for any task.
        .filter(r => r.paths.length === 0)
        .map((rule, order) => {
            const plain = plainText(rule.text);
            const sentence = askingSentence(plain);
            const ask = STRONG.test(sentence) ? 3 : MEDIUM.test(sentence) ? 2 : WEAK.test(sentence) ? 1 : 0;
            const shared = new Set(meaningfulWords(plain).filter(w => goalWords.has(w))).size;
            const agentFile = CONTRIBUTING_FILES.includes(rule.source) ? 0 : 1;
            const repeats = [...sentence.matchAll(/`([^`]+)`/g)].some(m => given.has(m[1]));
            return { rule, sentence, ask, shared, repeats, score: ask + 2 * shared + agentFile, order };
        })
        // A sentence that ends in a colon introduces what follows it (a list, a code block) and says little without it.
        .filter(s => !s.repeats && (s.ask > 0 || s.shared >= 2) && s.sentence.length >= 20 && !s.sentence.endsWith(':'))
        .sort((a, b) => b.score - a.score || a.order - b.order);
    const seen = new Set<string>();
    const items: BriefingItem[] = [];
    for (const s of scored) {
        const text = summarize(s.sentence);
        const key = text.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        // Never marked [must]: only the rules the reviewer checks a change against block; a summary is the repository's advice.
        items.push({ kind: 'rule', text, cite: `${s.rule.source}${s.rule.line ? `:${s.rule.line}` : ''}`, id: `rule:${s.rule.id}` });
        if (items.length >= limit) break;
    }
    return items;
}

/** The sentence of a rule that asks something, the strongest ask first; the first sentence when none asks. */
function askingSentence(text: string): string {
    const sentences = text.split(/(?<=[.!?])\s+(?=[A-Z`*(])/);
    return sentences.find(s => STRONG.test(s)) ?? sentences.find(s => MEDIUM.test(s)) ?? sentences.find(s => WEAK.test(s)) ?? sentences[0];
}

/** A rule's words without Markdown decoration: links by their text, no emphasis markers, no admonition marks or comments. */
function plainText(text: string): string {
    return text
        .replace(/<!--[\s\S]*?-->/g, ' ')
        .replace(/^>\s*(\[!\w+\]\s*>?)?\s*/, '')
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/(\*\*|__)(.+?)\1/g, '$2')
        .replace(/\s+/g, ' ')
        .trim();
}

/** A sentence, cut at a word to SUMMARY_MAX_CHARS with an ellipsis when it is longer. */
function summarize(first: string): string {
    if (first.length <= SUMMARY_MAX_CHARS) return first;
    const cut = first.slice(0, SUMMARY_MAX_CHARS - 1);
    return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), 40)).replace(/[,;:\s]+$/, '')}…`;
}

/**
 * What git history says about the task's files: the recent fixes and reverts that touched them (or their folders),
 * and the files that usually change with them. Nothing when no files are known.
 */
export function historyItems(cwd: string, files: string[], commits: HistoryCommit[]): BriefingItem[] {
    if (!files.length || !commits.length) return [];
    const items: BriefingItem[] = [];
    const where = describeFiles(files);
    const span = `last ${commits.length.toLocaleString('en-US')} commits`;
    const { fixes, near } = pastFixes(commits, files);
    if (fixes.length) {
        const list = fixes.map(c => `\`${c.hash}\` ${clip(c.subject, 90)} (${new Date(c.time * 1000).toISOString().slice(0, 10)})`).join('; ');
        const place = near ? `in ${describeFiles(near.map(d => `${d}/`))}` : 'here';
        items.push({ kind: 'fix', text: `Past fixes ${place}, read them before changing this code: ${list}.`, cite: `git log of ${near ? describeFiles(near.map(d => `${d}/`)) : where}, ${span}`, id: `fix:${fixes.map(c => c.hash).join(',')}` });
    }
    const { partners, of } = coChanged(commits, files, f => fs.existsSync(path.join(cwd, f)));
    if (partners.length) {
        const list = partners.map(p => `\`${p.file}\` (${p.together} of ${of} commits)`).join(', ');
        items.push({ kind: 'co-change', text: `Usually changes together with ${where}: ${list}. Check whether your change needs them too.`, cite: `git log of ${where}, ${span}`, id: `co-change:${partners.map(p => p.file).join(',')}` });
    }
    return items;
}

/** One file by its path; several by the first and how many more. */
function describeFiles(files: string[]): string {
    return files.length === 1 ? `\`${files[0]}\`` : `\`${files[0]}\` and ${files.length - 1} more`;
}

function clip(text: string, max: number): string {
    return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}

function exists(cwd: string, file: string): boolean {
    return fs.existsSync(path.join(cwd, file));
}

function read(cwd: string, file: string): string | undefined {
    try {
        return fs.readFileSync(path.join(cwd, file), 'utf8');
    } catch {
        return undefined;
    }
}

function readJson(file: string): Record<string, any> | undefined {
    try {
        const value = JSON.parse(fs.readFileSync(file, 'utf8'));
        return value && typeof value === 'object' ? value : undefined;
    } catch {
        return undefined;
    }
}
