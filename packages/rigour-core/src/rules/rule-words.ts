/**
 * What a written rule bans in so many words, and where a change does it: "never use `x`", "use `y`, never `x`",
 * "never commit `.env`". No model and no guess: a rule is read this way only when the sentence ends where the ban does.
 * Any condition, exception or scope in it ("in handlers", "unless", "without a timeout", a heading that names one part of
 * the code) and its words alone cannot settle it, so it is asked of whoever can read the change (rule-check.ts). "Do not
 * edit `src/gen/`" is one of those: running the generator changes the folder too, and only its author knows which it was.
 */
import path from 'path';
import micromatch from 'micromatch';
import { orderSentences, sentencesOf } from './rule-strength.js';

export interface Ban {
    kind: 'code' | 'module' | 'path';
    /** As the rule writes it: `console.log`, `lodash`, `src/gen/`. */
    name: string;
    /** Written with its parentheses (`print()`): only a call of it counts, never the name in an import or a type. */
    call?: true;
}

export interface Bans {
    bans: Ban[];
    /** The bans are all the rule orders: nothing else in it is left to check. */
    complete: boolean;
}

/** A word that puts a condition on the rule: what its other words ban may be fine somewhere. */
const CONDITION = /\b(?:except|exception|exceptions|unless|other than|apart from|only (?:if|when|in|for|where)|outside|allowed (?:in|for|when)|if|when|where|while|without|but not|legacy|new code|existing)\b/i;
const NAME = '`([^`]+)`';
const NAMES = `${NAME}(?:(?:,\\s*(?:or\\s+|and\\s+)?|\\s+or\\s+|\\s+and\\s+)${NAME})*`;
const NOUN = '(?:\\s+(?:type|types|function|functions|method|helper|statement|statements|call|calls|keyword|operator|package|library|module|dependency|directly|anywhere|at all|ever|again|instead|files?|folder|directory))*';
/** Where a ban ends: the sentence, or a reason or an alternative after it. */
const END = '\\s*(?:$|[.!]|\\(|,?\\s*[-–—]\\s|,\\s*(?:use|prefer|it|they|this|that|because|since|as)\\b|\\s(?:because|since)\\b)';
const NEGATIVE = '(?:never|always avoid|do not|don\'t|must never|must not|avoid)';
const USE_VERB = '(?:use|call|import|add|introduce|install|write|reach for|rely on|depend on|import from)';
const COMMIT_VERB = '(?:commit|check in)';
const LEAD = '^\\W*(?:(?:please|also|but|and|then|we|you|agents?)\\s+){0,2}';

const USE_BAN = new RegExp(`${LEAD}${NEGATIVE}\\s+(?:ever\\s+)?${USE_VERB}\\s+(?:the\\s+|a\\s+|an\\s+|any\\s+|raw\\s+)?(${NAMES})(${NOUN})${END}`, 'i');
const COMMIT_BAN = new RegExp(`${LEAD}${NEGATIVE}\\s+(?:ever\\s+)?${COMMIT_VERB}\\s+(?:the\\s+|any\\s+|a\\s+)?(${NAMES})(${NOUN})${END}`, 'i');
const INSTEAD = new RegExp(`^\\W*(?:always\\s+|you must\\s+|must\\s+)?(?:use|import|call|prefer)\\s+(?:the\\s+)?${NAME}${NOUN}\\s*(?:,|[-–—])?\\s*(?:and\\s+)?(?:instead of|rather than|over|not|never(?:\\s+use)?)\\s+(?:the\\s+|a\\s+|raw\\s+)?(${NAMES})(${NOUN})${END}`, 'i');

const namesIn = (list: string): string[] => [...list.matchAll(/`([^`]+)`/g)].map(m => m[1].trim());
const isPath = (name: string): boolean => /^(?:\.\/)?[\w@.*~-]+(?:\/[\w@.*~-]*)+$/.test(name) || /^\.?[\w*-]+\.[a-z]{2,5}$/i.test(name) || /^\.[a-z][\w.-]*$/i.test(name);
/** Words of a language that are also words of English: matched only where the language uses them as code. */
const KEYWORDS: Record<string, { files: RegExp; use: RegExp }> = {
    any: { files: /\.[cm]?tsx?$/, use: /(?::\s*|<|\bas\s+|\|\s*|,\s*)any\b(?!\s*[:(])|\bany\[\]/ },
    'as any': { files: /\.[cm]?tsx?$/, use: /\bas\s+any\b/ },
    var: { files: /\.[cm]?[jt]sx?$/, use: /(?:^|[\s;({])var\s+[\w$[{]/ },
};

/** A name exact enough to look for in code: a call, a dotted or compound name, a keyword above. A plain word is not. */
function codeName(name: string): string | undefined {
    const bare = name.replace(/\(\s*\)$/, '').trim();
    if (Object.hasOwn(KEYWORDS, bare)) return bare;
    if (!/^[A-Za-z_$][\w$]*(?:(?:\.|::)[A-Za-z_$][\w$]*)*$/.test(bare)) return undefined;
    return bare !== name || /[.:_$]|[a-z][A-Z]/.test(bare) ? bare : undefined;
}

const MODULE = /^(?:@[\w.-]+\/)?[a-z][\w.-]*$/;

function useBan(name: string, noun: string, sentence: string): Ban | undefined {
    const module = /\b(?:package|library|module|dependency)\b/i.test(noun) || /\b(?:import|install|depend on)\b/i.test(sentence.split('`')[0]);
    if (module && MODULE.test(name)) return { kind: 'module', name };
    const code = codeName(name);
    return code ? { kind: 'code', name: code, ...(/\(\s*\)$/.test(name) ? { call: true as const } : {}) } : undefined;
}

function bansOf(sentence: string): Ban[] | undefined {
    if (CONDITION.test(sentence.replace(/`[^`]*`/g, '`x`'))) return undefined;
    const commit = COMMIT_BAN.exec(sentence);
    if (commit) return every(namesIn(commit[1]), name => (isPath(name) ? { kind: 'path', name: name.replace(/^\.\//, '') } : undefined));
    const use = USE_BAN.exec(sentence);
    if (use) return every(namesIn(use[1]), name => useBan(name, use[use.length - 1] ?? '', sentence));
    const instead = INSTEAD.exec(sentence);
    return instead ? every(namesIn(instead[2]), name => useBan(name, instead[instead.length - 1] ?? '', sentence)) : undefined;
}

/** All of the names, or nothing: a list read by half would report half a rule as the whole. */
function every(names: string[], read: (name: string) => Ban | undefined): Ban[] | undefined {
    const bans = names.map(read);
    return names.length && bans.every(Boolean) ? bans as Ban[] : undefined;
}

/** Words in a heading that say nothing about which code its rules are for. */
const GENERAL_HEADING = /\b(?:rules?|conventions?|guidelines?|standards?|principles?|instructions?|code|coding|style|quality|general|important|critical|hard|core|key|project|repository|repo|engineering|development|agents?|practices|best|constraints?|requirements?|anti-?patterns?|do|don'?ts?|not|never|always|must|avoid|and|the|our|for|of|this|in|things|to|what|typescript|javascript|language|notes?|overview|working|with|non-negotiables?|boundaries)\b/gi;

/** Whether the headings a rule sits under name a part of the code, a tool or a time: its rules are for that, not for every change. */
function headingNarrows(headings: string[] | undefined): boolean {
    return (headings ?? []).some(h => /[a-z]/i.test(h.replace(/`[^`]*`/g, ' x ').replace(GENERAL_HEADING, ' ')));
}

/** What the rule bans in so many words; empty when its words alone cannot settle it. */
export function readBans(rule: { text: string; headings?: string[] }): Bans {
    // Emphasis comes off the prose only: `*.pem` and `_private` are names as written.
    const plain = rule.text.replace(/`[^`]*`|\*{1,3}|(?<!\w)_{1,3}(?=\w)|(?<=\w)_{1,3}(?!\w)/g, m => (m[0] === '`' ? m : '')).replace(/[’]/g, "'");
    const none: Bans = { bans: [], complete: false };
    // One condition anywhere may govern all of it ("Never use `x`. Exception: the CLI.").
    if (headingNarrows(rule.headings) || CONDITION.test(plain.replace(/`[^`]*`/g, '`x`'))) return none;
    const read = sentencesOf(plain).map(bansOf).filter((b): b is Ban[] => !!b);
    const bans = read.flat();
    return bans.length ? { bans, complete: orderSentences(rule.text).length <= read.length } : none;
}

const CODE_FILE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro|py|rb|go|rs|java|kt|kts|cs|php|swift|scala|c|cc|cpp|h|hpp|dart|ex|exs|lua)$/;
const HASH_COMMENTS = /\.(?:py|rb|ex|exs)$/;

/** A line of code without its strings and comments: a name in either is not a use of it. */
function codeOf(line: string, file: string): string {
    const noStrings = line.replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g, "''");
    if (/^\s*(?:\*|\/\*|\/\/|<!--)/.test(noStrings)) return '';
    const noComment = noStrings.replace(/\/\*.*?\*\//g, ' ').replace(/(^|[^:])\/\/.*$/, '$1');
    return HASH_COMMENTS.test(file) ? noComment.replace(/#.*$/, '') : noComment;
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

function usesCode({ name, call }: Ban, line: string, file: string): boolean {
    const code = codeOf(line, file);
    const keyword = Object.hasOwn(KEYWORDS, name) ? KEYWORDS[name] : undefined;
    if (keyword) return keyword.files.test(file) && keyword.use.test(code);
    // Its own definition, and its name as a key or a parameter, are not a use.
    if (new RegExp(`\\b(?:function|def|func|fn|class|interface|type|enum)\\s+${escaped(name)}\\b`).test(code)) return false;
    return new RegExp(`(?<![\\w$.:])${escaped(name)}${call ? '\\s*\\(' : '(?![\\w$]|\\s*\\??:(?!:))'}`).test(code);
}

/** The import itself, and not one shown in a comment or a string: with strings emptied, the line still reads as an import. */
function usesModule(name: string, line: string, file: string): boolean {
    const code = codeOf(line, file);
    if (file.endsWith('.py')) return new RegExp(`^\\s*(?:from|import)\\s+${escaped(name)}(?:[\\s.,]|$)`).test(code);
    return /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)''/.test(code)
        && new RegExp(`(?:\\bfrom\\s*|\\bimport\\s*\\(?\\s*|\\brequire\\s*\\(\\s*)['"]${escaped(name)}(?:/[^'"]*)?['"]`).test(line);
}

/** Whether `file` is the one a rule names: the file itself, one under the folder, or one its glob matches. */
function pathMatches(name: string, file: string): boolean {
    if (name.includes('*')) return micromatch.isMatch(name.includes('/') ? file : path.posix.basename(file), name, { dot: true });
    if (name.endsWith('/')) return file.startsWith(name) || file.includes(`/${name}`);
    return file === name || file.startsWith(`${name}/`) || (!name.includes('/') && path.posix.basename(file) === name);
}

/** The added lines of a file where the change does what `ban` says not to. A path ban is broken by the file's first changed line. */
export function breaksIn(ban: Ban, file: string, added: Array<{ line: number; text: string }>): Array<{ line: number; text: string }> {
    if (ban.kind === 'path') return pathMatches(ban.name, file) ? added.slice(0, 1) : [];
    if (!CODE_FILE.test(file)) return [];
    return added.filter(({ text }) => (ban.kind === 'module' ? usesModule(ban.name, text, file) : usesCode(ban, text, file)));
}

export const isCodeFile = (file: string): boolean => CODE_FILE.test(file);

/**
 * How a rule that stops work gets checked without a model reviewer: by its words alone, by asking the agent whose change
 * touches what it names, or, when it names nothing Rigour can look for and no person set it to stop, not at all.
 */
export function howChecked(rule: { text: string; headings?: string[]; paths: string[]; symbols: string[]; chosen?: true }): 'words' | 'agent' | 'nothing' {
    if (readBans(rule).complete) return 'words';
    return rule.paths.length || rule.symbols.length || rule.chosen ? 'agent' : 'nothing';
}
