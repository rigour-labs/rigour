/**
 * The files a plan names, read from a line of it as a person or an AI writes one: in backticks or plain, absolute or
 * from the repository's top, a folder, a glob, a bare name, or the end of a longer path (`sync/job.ts`). Which of them
 * the plan means to change is in how the line says it: "reuse `x` from `src/util.ts`" names a file to read, "leave
 * `src/api/` alone" one to keep out of.
 */
import path from 'path';
import { isPath } from '../goal/goal.js';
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
const READ_ONLY = /\b(?:follow(?:s|ing)?|like|see|mirror(?:s|ing)?|similar to|same (?:as|way as)|patterns? (?:in|from|of)|as in|based on|modell?ed on|reference|refer to|reus(?:e|es|ing)\b[^.;]*\b(?:from|in)|import(?:s|ed|ing)?\b[^.;]*\bfrom|calls?\b[^.;]*\bfrom)\s*:?\s*$/i;
/** Said of a file to keep out of, before its name or after it. */
const KEEP_OUT_BEFORE = /(?:\b(?:do(?:es)? not|don['’]t|never|won['’]t|without|not)\s+(?:be\s+)?(?:touch|chang|edit|modif|alter|rewrit)\w*|\bleav(?:e|es|ing))\b[^.;]*$/i;
const KEEP_OUT_AFTER = /^[^.;,]{0,24}\b(?:unchanged|untouched|alone|as (?:it )?is|out of (?:it|this))\b/i;

/** Files known by a name that has no extension the goal check would read as one. */
const NAMED_FILE = /^(?:(?:Dockerfile|Makefile|Procfile|Gemfile|Rakefile|Jenkinsfile|Justfile|LICENSE|CODEOWNERS)(?:\.\w+)?|\.(?:env|git|docker|editor|eslint|prettier|npm|nvm|node|babel|browserslist|stylelint)[\w.-]*)$/;
const isFile = (name: string): boolean => isPath(name) || NAMED_FILE.test(name);

interface Named { token: string; ticked: boolean; before: string; after: string }

/** Every word or backticked run of a line that could be a path, with what stands before and after it. */
function candidates(line: string): Named[] {
    const found: Named[] = [];
    const rest = line.replace(/`([^`\n]+)`/g, (whole, inner: string, at: number) => {
        found.push({ token: inner.trim(), ticked: true, before: line.slice(0, at), after: line.slice(at + whole.length) });
        return ' '.repeat(whole.length);
    });
    for (const m of rest.matchAll(/[^\s,;()[\]"'<>|]+/g)) {
        const token = m[0].replace(/^[*_]+(?=[\w.])|[*_.:!?]+$/g, '');
        if (/[./\\]/.test(token) || NAMED_FILE.test(token)) found.push({ token, ticked: false, before: line.slice(0, m.index), after: line.slice(m.index + m[0].length) });
    }
    return found;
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
    if (/[*?{[]/.test(named)) return [repo.folders.has(first) || /[*?{[]/.test(first) ? named : `**/${named}`];
    if (repo.files.has(plain) || repo.folders.has(plain)) return [plain];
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

function meant(token: string, repo: RepoFiles, ticked: boolean): string[] {
    const named = /\s/.test(token) ? undefined : fromTop(token, repo.top);
    if (!named || (!isFile(named) && !repo.files.has(named))) return [];
    return named.includes('/') ? byPath(named, repo) : byName(named, repo, ticked);
}

export interface LinePaths { planned: string[]; kept: string[] }

/** The paths a line names: those it plans to change, and those it says to keep out of. */
export function linePaths(line: string, repo: RepoFiles): LinePaths {
    const planned = new Set<string>();
    const kept = new Set<string>();
    for (const { token, ticked, before, after } of candidates(line)) {
        const paths = meant(token, repo, ticked);
        if (KEEP_OUT_BEFORE.test(before) || KEEP_OUT_AFTER.test(after)) paths.forEach(p => kept.add(p));
        else if (!READ_ONLY.test(before)) paths.forEach(p => planned.add(p));
    }
    return { planned: [...planned], kept: [...kept] };
}
