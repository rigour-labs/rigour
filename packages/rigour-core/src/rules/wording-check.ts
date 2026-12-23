/**
 * Whether a new wording of a rule is one Rigour could hold a change to: read by the same reader that found the old one
 * names nothing (rule-words.ts), about files and code that are here, and as much of an order as it was. Whether it still
 * asks the same thing is not judged: a person reads the two side by side.
 */
import micromatch from 'micromatch';
import { gitText } from '../review-learning/made-here.js';
import { namesFile, ruleCovers, type RepoRule } from '../review-learning/repo-rules.js';
import { isOrder } from './rule-strength.js';
import { howChecked, isCodeFile, readBans } from './rule-words.js';

/** A name the new wording brings in, and in how many files it is found. */
export interface NamedHere { name: string; files: number; kind: 'path' | 'code' | 'ban' }

export interface CheckedWording {
    how: 'words' | 'agent';
    names: NamedHere[];
    /** In backticks, and neither a path nor a name to look up: a command, a phrase of the language. */
    notLookedUp: string[];
}

/** Words that turn an order into advice. */
const WEAKER = /\b(?:should|ought to|prefer(?:ably|red)?|consider|try to|ideally|(?:where|when|if) possible|generally|usually|recommended|encouraged)\b/gi;
/** The most a wording may add: it names code, it does not explain. */
const MAX_ADDED = 300;
const CODE_NAME = /^@?[A-Za-z_$][\w$]*(?:(?:\.|::|#)[A-Za-z_$][\w$]*)*$/;

const quoted = (text: string): string[] => [...new Set([...text.matchAll(/`([^`]+)`/g)].map(m => m[1].trim()))];
const softWords = (text: string): string[] => (text.replace(/`[^`]*`/g, '').match(WEAKER) ?? []).map(word => word.toLowerCase());

/** What is wrong with the words themselves; undefined when nothing is. */
function wordingFault(before: RepoRule, after: RepoRule): string | undefined {
    if (after.text === before.text) return 'That is the rule as it is.';
    if (/\p{C}/u.test(after.text)) return 'The wording holds characters nobody can see.';
    if (after.text.length > before.text.length + MAX_ADDED) return `The wording adds more than ${MAX_ADDED} characters: name the file or code, and leave the explanation out.`;
    if (!isOrder(after.text)) return 'The rule is an order, and this wording is not: keep its must, must not, never or always.';
    const had = softWords(before.text);
    const softer = softWords(after.text).find(word => !had.includes(word));
    if (softer) return `"${softer}" makes the rule weaker than it is: a clearer wording asks the same.`;
    if (howChecked(after) === 'nothing') return 'It still names nothing a change can be matched to. Name a file, a folder or a function in backticks, as `src/jobs/` or `withLock()`; in a shell, put the wording in single quotes, or it takes the backticks away.';
    return undefined;
}

const filesHere = (cwd: string): string[] => gitText(cwd, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'])?.split('\0').filter(Boolean) ?? [];

/** The code files that use a name, as whole words. */
function filesUsing(cwd: string, name: string): string[] {
    return (gitText(cwd, ['grep', '-l', '-z', '-w', '-F', '--untracked', '-e', name]) ?? '').split('\0').filter(file => file && isCodeFile(file));
}

/**
 * The files a path stands for as the reader takes it: a pattern is read as the folder before its first star, so that is
 * what is counted, once the pattern itself is known to match something.
 */
function filesNamed(name: string, files: string[]): string[] {
    const star = name.indexOf('*');
    if (star >= 0 && !micromatch.some(files, name.endsWith('/') ? `${name}**` : name, { dot: true })) return [];
    const read = star >= 0 ? name.slice(0, star) : name;
    return files.filter(file => namesFile(read, file));
}

/** Looks one name up where the rule applies; undefined when it is nothing to look up. Throws when it is not there. */
function lookUp(cwd: string, name: string, after: RepoRule, covered: string[]): NamedHere | undefined {
    const bare = name.replace(/\(.*\)$/, '').replace(/^\.\//, '');
    const { bans, complete } = readBans(after);
    // What a rule bans by name may be nowhere: that is the point of it.
    const banned = complete && bans.some(ban => ban.name === bare);
    const isPath = after.paths.some(p => bare.startsWith(p));
    if (!isPath && !banned && !CODE_NAME.test(bare)) return undefined;
    const files = isPath ? filesNamed(bare, covered) : filesUsing(cwd, bare).filter(file => ruleCovers(after, file));
    if (!files.length && !banned) throw new Error(isPath ? `\`${name}\` is no file or folder ${where(after)}: name one that is, from the repository's top.` : `\`${name}\` is in no code file ${where(after)}: name code that is there.`);
    return { name, files: files.length, kind: banned ? 'ban' : isPath ? 'path' : 'code' };
}

/** Checks the new wording of a rule, or throws what is wrong with it. `before` and `after`: the rule as read with each. */
export function checkWording(cwd: string, before: RepoRule, after: RepoRule): CheckedWording {
    const fault = wordingFault(before, after);
    if (fault) throw new Error(fault);
    const had = new Set(quoted(before.text));
    const covered = filesHere(cwd).filter(file => ruleCovers(after, file));
    const looked = quoted(after.text).filter(name => !had.has(name)).map(name => ({ name, found: lookUp(cwd, name, after, covered) }));
    return {
        how: readBans(after).complete ? 'words' : 'agent',
        names: looked.map(l => l.found).filter((found): found is NamedHere => !!found),
        notLookedUp: looked.filter(l => !l.found).map(l => l.name),
    };
}

/** Where the rule applies, as a refusal says it. */
const where = (rule: RepoRule): string => (rule.scope ? `in ${rule.scope}, which this rule is for` : rule.globs ? `among the files this rule is for (${rule.globs.join(', ')})` : 'here');
