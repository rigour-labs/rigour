/**
 * Which git commands the API judge's `git` tool may run: an allowlist, never a blocklist. Git accepts any unique prefix
 * of a long option (`--op=…` is `--open-files-in-pager=…`, which runs a command; `--out=…` is `--output=…`), and many
 * options read a file anywhere on the machine (`blame --contents`, `--exclude-from`, `--ignore-revs-file`). So each
 * subcommand has its exact options, every other option is refused, and no argument may reach outside the repository.
 * `grep` is not here: the `search` tool runs it with fixed arguments.
 */
import fs from 'fs';
import path from 'path';

/** A subcommand's options: exact spellings, attached forms (`-n5`, `--format=…`), and ones whose value is the next argument. */
interface OptionSpec { exact: string[]; attached?: RegExp[]; next?: Record<string, RegExp> }

const NUMBER = /^[0-9]{1,6}$/;
const RANGE = /^[0-9]{1,7},[0-9+-]{1,8}$/;
const FORMAT = /^--(?:format|pretty)=[^\n]{0,200}$/;
const OUTPUT_SHAPE = ['--stat', '--name-only', '--name-status', '--oneline', '-p', '--patch', '--no-patch', '-w', '--ignore-all-space', '--word-diff'];

const SUBCOMMANDS: Record<string, OptionSpec> = {
    log: {
        exact: [...OUTPUT_SHAPE, '--no-merges', '--first-parent', '--reverse', '--follow', '--decorate', '--graph'],
        attached: [/^-[0-9]{1,6}$/, /^-n[0-9]{1,6}$/, /^--max-count=[0-9]{1,6}$/, /^--(?:since|until|after|before)=[\w :.+-]{1,40}$/, /^--author=[^\n]{1,100}$/, /^--grep=[^\n]{1,200}$/, FORMAT, /^-[SG][^\n]{1,200}$/],
        next: { '-n': NUMBER },
    },
    show: { exact: OUTPUT_SHAPE, attached: [FORMAT] },
    diff: { exact: [...OUTPUT_SHAPE, '--cached', '--staged'], attached: [/^-U[0-9]{1,3}$/, /^--unified=[0-9]{1,3}$/] },
    blame: { exact: ['-w', '-s', '-e', '--porcelain', '--line-porcelain'], attached: [/^-L[0-9]{1,7},[0-9+-]{1,8}$/], next: { '-L': RANGE } },
    'ls-files': { exact: ['-s', '--stage', '--cached'] },
    'rev-parse': { exact: ['--abbrev-ref', '--short', '--verify'] },
    'merge-base': { exact: ['--is-ancestor'] },
};

export const GIT_SUBCOMMANDS = Object.keys(SUBCOMMANDS);

/**
 * Why `args` may not run in the repository at `cwd` (undefined when they may). `inside` gives a path's real location
 * when it is inside the repository or the review's inputs, else nothing.
 */
export function gitRefusal(args: string[], cwd: string, inside: (p: string) => string | undefined): string | undefined {
    const [command, ...rest] = args;
    const spec = command ? SUBCOMMANDS[command] : undefined;
    if (!spec) return `only git ${GIT_SUBCOMMANDS.join(', ')} (search the files with the search tool)`;
    let paths = false;
    for (let i = 0; i < rest.length; i++) {
        const arg = rest[i];
        if (paths || !arg.startsWith('-')) {
            if (leavesRepository(arg, cwd, inside)) return `${arg} is outside the repository`;
            continue;
        }
        if (arg === '--') {
            paths = true;
            continue;
        }
        if (spec.exact.includes(arg) || spec.attached?.some(re => re.test(arg))) continue;
        const next = spec.next?.[arg];
        if (next && rest[i + 1] !== undefined && next.test(rest[i + 1])) {
            i++;
            continue;
        }
        return `option ${arg} is not allowed for git ${command}`;
    }
    return undefined;
}

/**
 * A revision or path argument that reaches outside the repository: absolute, from a home folder, with a `..` step (a
 * range such as `main..feature` has none), or a name on disk that resolves outside it (a link out). `<rev>:<path>`
 * reads git's own objects, so only its path part is checked for a step up. A name that is not on disk is a revision.
 */
function leavesRepository(arg: string, cwd: string, inside: (p: string) => string | undefined): boolean {
    const objectPath = /^[^:\\/]+:(.*)$/.exec(arg)?.[1];
    const candidate = objectPath ?? arg;
    if (path.isAbsolute(candidate) || path.win32.isAbsolute(candidate) || candidate.startsWith('~') || /(^|[\\/])\.\.([\\/]|$)/.test(candidate)) return true;
    if (objectPath !== undefined || inside(arg)) return false;
    try {
        fs.lstatSync(path.resolve(cwd, arg));
        return true; // on disk, yet not inside: a link out
    } catch {
        return false; // not on disk: a revision
    }
}
