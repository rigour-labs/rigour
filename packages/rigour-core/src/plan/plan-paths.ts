/**
 * The files a plan names, read from a line of it as a person or an AI writes one: in backticks or plain, absolute or
 * from the repository's top, a folder, a glob, a bare name, or the end of a longer path (`sync/job.ts`). Which of them
 * the plan means to change is in how the line says it: "reuse `x` from `src/util.ts`" names a file to read, "leave
 * `src/api/` alone" one to keep out of. Only plain words count as that: a file whose sentence can be read both ways is
 * one to change, since stopping planned work is worse than missing an edit.
 */
import path from 'path';
import { isGlob, isPath } from '../goal/goal.js';
import { spawnSync } from 'child_process';

/** The most files a name that is not a whole path may stand for: past that it says nothing (`index.ts`). */
const MAX_MEANT = 5;

/** What the repository holds, so a word is told from a path and a short name from the file it means. */
export interface RepoFiles { top: string; files: Set<string>; folders: Set<string> }

export function repoFiles(top: string): RepoFiles {
    const listed = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: top, encoding: 'utf8', timeout: 10_000, maxBuffer: 64 * 1024 * 1024 });
    const files = listed.status === 0 ? listed.stdout.split('\0').filter(Boolean) : [];
    const folders = new Set<string>();
    for (const file of files) for (let dir = path.posix.dirname(file); dir !== '.' && !folders.has(dir); dir = path.posix.dirname(dir)) folders.add(dir);
    return { top, files: new Set(files), folders };
}

/** Said of a file that is only read: the words right before its name. */
const READ_ONLY = /(?:\b(?:follow(?:s|ing)?|like|see|mirror(?:s|ing)?|similar to|same (?:as|way as)|patterns? (?:in|from|of)|as in|based on|modell?ed on|reference|refer to|reus(?:e|es|ing)\b[^.;,]*\b(?:from|in)|(?<!\b(?:the|of|any|no)\s)us(?:e|es|ing)\b[^.;,]*\bfrom|add(?:s|ing)?\s+(?:an?\s+|the\s+)?imports?\b[^.;,]*\bfrom)|(?:^|[.:;,]|\b(?:and|then))\s*(?:[-*+]\s+|\d+[.)]\s+)?import(?:s|ing)?\b[^.;,]*\bfrom)\s*:?\s*$/i;
/** Said before those words, the file is where something is taken out. */
const TAKES_OUT = /\b(?:remov|delet|drop|stop|replac|mov|extract|unused|strip)\w*\b[^.:;,]*$/i;

/** What a sentence can say to keep out of besides the file itself. */
const ANYTHING_IN = String.raw`(?:(?:anything|any(?:\s+other)?\s+(?:files?|code)|(?:the\s+)?(?:files?|code|contents?)|everything|all\s+files)\s+(?:in|under|inside|of)\s+)`;
/** Said of a file to keep out of, right before its name: at most two words of its own between, no "in", no "when". */
const KEEP_OUT_BEFORE = new RegExp(String.raw`(?:\b(?:do(?:es)? not|don['’]t|never|won['’]t|without|not)\s+(?:be\s+)?(?:touch|chang|edit|modif|alter|rewrit)\w*|\bleav(?:e|es|ing)\s+out)\s*:?\s*(?:either\s+)?${ANYTHING_IN}?(?:(?:the|our|its|this|existing|old|legacy|current|public|shared|generated)\s+){0,2}$`, 'i');
/** Said right after its name, when the file is what is spoken of and not a place something is in. */
const KEEP_OUT_AFTER = /^\s*(?:\([^)]*\)\s*)?(?:itself\s+|(?:folder|file|module|package|directory)s?\s+)?(?:(?:is|are|stays?|remains?|must (?:stay|be left)|should (?:stay|be left)|will (?:stay|be left)|to be left|left|kept)\s+)?(?:completely\s+|entirely\s+|exactly\s+)?(?:unchanged|untouched|alone|as (?:(?:it|they) )?(?:is|are)|out of (?:it|this))\b/i;
const PART_OF = /\b(?:of|in|from|for|to|on|with)\s*$/i;
const ALL_OF = new RegExp(`\\b${ANYTHING_IN}$`, 'i');

/** Files known by a name that has no extension the goal check would read as one. */
const NAMED_FILE = /^(?:(?:Dockerfile|Makefile|Procfile|Gemfile|Rakefile|Jenkinsfile|Justfile|LICENSE|CODEOWNERS)(?:\.\w+)?|\.(?:env|git|docker|editor|eslint|prettier|npm|nvm|node|babel|browserslist|stylelint)[\w.-]*)$/;
const isFile = (name: string): boolean => isPath(name) || NAMED_FILE.test(name);

interface Named { token: string; ticked: boolean; from: number; to: number }

/** Every word or backticked run of a line that could be a path, in order, with where it stands. */
function candidates(line: string): Named[] {
    const found: Named[] = [];
    const rest = line.replace(/`([^`\n]+)`/g, (whole, inner: string, at: number) => {
        found.push({ token: inner.trim(), ticked: true, from: at, to: at + whole.length });
        return ' '.repeat(whole.length);
    });
    for (const m of rest.matchAll(/(?:[^\s,;()[\]"'<>|]|(?<=^|[\s/])\[{1,2}(?:\.{3})?[\w-]+\]{1,2}(?=[/.]))+/g)) {
        const token = m[0].replace(/^[*_]+(?=[\w.])|[*_.:!?]+$/g, '');
        if (/[./\\]/.test(token) || NAMED_FILE.test(token)) found.push({ token, ticked: false, from: m.index, to: m.index + m[0].length });
    }
    return found.sort((a, b) => a.from - b.from);
}

/** A path as the repository names it: from its top, with `/`, without a line number. Undefined for one outside it. */
function fromTop(token: string, top: string): string | undefined {
    let named = token.replace(/\\/g, '/').replace(/(?::\d+(?:[-:]\d+)?|#L\d+(?:-L?\d+)?)$/, '');
    const root = top.replace(/\\/g, '/').replace(/\/+$/, '');
    if (named.toLowerCase().startsWith(`${root.toLowerCase()}/`)) named = named.slice(root.length + 1);
    named = named.replace(/^(?:\.\/)+/, '');
    return !named || /^(?:\/|~|[A-Za-z]:|\.\.\/|[a-z]+:\/\/)/.test(named) ? undefined : named;
}

/** What a bare file name means: the file at the top, else the few files called that, else a new one anywhere. */
function byName(name: string, repo: RepoFiles, ticked: boolean): string[] {
    if (repo.files.has(name)) return [name];
    if (!isFile(name) || (/^\.\w+$/.test(name) && !NAMED_FILE.test(name)) || /^(?:res|req|response|request|data|this)\./.test(name)) return []; // `.ts` is a kind of file, `res.json` a call
    const called = [...repo.files].filter(file => file.endsWith(`/${name}`));
    if (called.length > MAX_MEANT) return [];
    return called.length ? called : NAMED_FILE.test(name) ? [name] : ticked || !/\.js$/.test(name) ? [`**/${name}`] : []; // "Node.js" is no file
}

/** What a path with folders means: itself, or the few places in the repository it is the end of. */
function byPath(named: string, repo: RepoFiles): string[] {
    const plain = named.replace(/\/+$/, '');
    const first = plain.split('/')[0];
    if (repo.files.has(plain) || repo.folders.has(plain)) return [plain];
    if (isGlob(named)) return [repo.folders.has(first) || isGlob(first) ? named : `**/${named}`];
    const looksWritten = /\/$/.test(named) || isFile(path.posix.basename(plain));
    if (repo.folders.has(first)) return looksWritten || !path.posix.basename(plain).includes('.') ? [plain] : [];
    return inside(plain, repo, looksWritten);
}

/** The end of a longer path: the places it fits, or a new file beside them; a new top folder when nothing fits. */
function inside(plain: string, repo: RepoFiles, looksWritten: boolean): string[] {
    const ends = [...repo.files, ...repo.folders].filter(at => at.endsWith(`/${plain}`));
    if (ends.length) return ends.length > MAX_MEANT ? [] : ends;
    const folder = path.posix.dirname(plain);
    const folders = [...repo.folders].filter(at => at.endsWith(`/${folder}`));
    if (looksWritten && folders.length && folders.length <= MAX_MEANT) return folders.map(at => `${at}/${path.posix.basename(plain)}`);
    return looksWritten ? [plain] : []; // a branch name, a media type and "and/or" have a slash too
}

/** A name with a space in it, told from a command: the file is there, or the folder it is to be in. */
function spaced(token: string, repo: RepoFiles): string[] {
    const named = fromTop(token, repo.top)?.replace(/\/+$/, '');
    if (!named) return [];
    if (repo.files.has(named) || repo.folders.has(named)) return [named];
    const words = named.split(/\s+/);
    return named.includes('/') && isFile(words.at(-1)!) && !words.slice(0, -1).some(word => /\.\w+$/.test(word)) && repo.folders.has(path.posix.dirname(named)) ? [named] : [];
}

function meant(token: string, repo: RepoFiles, ticked: boolean): string[] {
    if (/\s/.test(token)) return ticked ? spaced(token, repo) : [];
    const named = fromTop(token, repo.top);
    if (!named || (!isFile(named) && !repo.files.has(named))) return [];
    return named.includes('/') ? byPath(named, repo) : byName(named, repo, ticked);
}

/** Names that follow each other with nothing but "," and "or" between: what is said of them is said of each. */
function lists(line: string, found: Named[]): Named[][] {
    const all: Named[][] = [];
    for (const name of found) {
        const last = all.at(-1);
        if (last && /^[\s,]*(?:and|or|nor|&)?\s*$/i.test(line.slice(last.at(-1)!.to, name.from))) last.push(name);
        else all.push([name]);
    }
    return all;
}

export interface LinePaths { planned: string[]; kept: string[] }

/** The paths a line names: those it plans to change, and those it says to keep out of. */
export function linePaths(line: string, repo: RepoFiles): LinePaths {
    const planned = new Set<string>();
    const kept = new Set<string>();
    for (const list of lists(line, candidates(line))) {
        const paths = list.flatMap(({ token, ticked }) => meant(token, repo, ticked));
        const [before, after] = [line.slice(0, list[0].from), line.slice(list.at(-1)!.to)];
        const keptOut = KEEP_OUT_BEFORE.test(before) || (KEEP_OUT_AFTER.test(after) && (!PART_OF.test(before) || ALL_OF.test(before)));
        if (keptOut) paths.forEach(p => kept.add(p));
        else if (!READ_ONLY.test(before) || TAKES_OUT.test(before)) paths.forEach(p => planned.add(p));
    }
    return { planned: [...planned], kept: [...kept] };
}
