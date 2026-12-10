/**
 * Which git commands the API judge's `git` tool may run: an allowlist, never a blocklist. Git accepts any unique prefix
 * of a long option (`--op=…` is `--open-files-in-pager=…`, which runs a command; `--out=…` is `--output=…`), and many
 * options read a file anywhere on the machine (`blame --contents`, `--exclude-from`, `--ignore-revs-file`). So each
 * subcommand has its exact options, every other option is refused, and no argument may reach outside the repository.
 * `grep` is not here: the `search` tool runs it with fixed arguments.
 */
import fs from 'fs';
import path from 'path';
import { secretVariables } from './judge-env.js';

/** A subcommand's options: exact spellings, attached forms (`-n5`, `--format=…`), and ones whose value is the next argument. */
interface OptionSpec { exact: string[]; attached?: RegExp[]; next?: Record<string, RegExp> }

const NUMBER = /^[0-9]{1,6}$/;
const RANGE = /^[0-9]{1,7},[0-9+-]{1,8}$/;
/** A format, never one with `%G` (a signature placeholder: git would run gpg on the commit's signature bytes). */
const FORMAT = /^--(?:format|pretty)=(?![^\n]*%G)[^\n]{0,200}$/;
const OUTPUT_SHAPE = ['--stat', '--name-only', '--name-status', '--oneline', '-p', '--patch', '--no-patch', '-w', '--ignore-all-space', '--word-diff', '--no-color', '-M'];
/** Diff shapes with a value: rename detection's threshold (`-M50%`) and which changes to list (`--diff-filter=AM`). */
const DIFF_SHAPE = [/^-M[0-9]{1,3}%?$/, /^--diff-filter=[ACDMRTUXBacdmrtuxb*]{1,12}$/];

const SUBCOMMANDS: Record<string, OptionSpec> = {
    log: {
        exact: [...OUTPUT_SHAPE, '--no-merges', '--first-parent', '--reverse', '--follow', '--decorate', '--graph'],
        attached: [/^-[0-9]{1,6}$/, /^-n[0-9]{1,6}$/, /^--max-count=[0-9]{1,6}$/, /^--(?:since|until|after|before)=[\w :.+-]{1,40}$/, /^--author=[^\n]{1,100}$/, /^--grep=[^\n]{1,200}$/, FORMAT, /^-[SG][^\n]{1,200}$/, ...DIFF_SHAPE],
        next: { '-n': NUMBER },
    },
    show: { exact: [...OUTPUT_SHAPE, '-s'], attached: [FORMAT, ...DIFF_SHAPE] },
    diff: { exact: [...OUTPUT_SHAPE, '--cached', '--staged'], attached: [/^-U[0-9]{1,3}$/, /^--unified=[0-9]{1,3}$/, ...DIFF_SHAPE] },
    blame: { exact: ['-w', '-s', '-e', '--porcelain', '--line-porcelain'], attached: [/^-L[0-9]{1,7},[0-9+-]{1,8}$/], next: { '-L': RANGE } },
    'ls-files': { exact: ['-s', '--stage', '--cached'] },
    'rev-parse': { exact: ['--abbrev-ref', '--short', '--verify'], attached: [/^--short=[0-9]{1,2}$/] },
    'merge-base': { exact: ['--is-ancestor'] },
};

export const GIT_SUBCOMMANDS = Object.keys(SUBCOMMANDS);

/**
 * Options added after the subcommand so a diff never runs a program: no external diff driver and no textconv filter,
 * whichever the repository's `.gitattributes` or config selects.
 */
const NO_PROGRAMS: Record<string, string[]> = { log: ['--no-ext-diff', '--no-textconv'], show: ['--no-ext-diff', '--no-textconv'], diff: ['--no-ext-diff', '--no-textconv'], blame: ['--no-textconv'] };

/**
 * Settings that keep git from running a program: no fsmonitor hook, and no signature program (a `%G` format, refused
 * above, or a signed commit shown some other way would hand the commit's signature bytes to gpg).
 */
const NO_PROGRAM_CONFIG = ['core.fsmonitor=false', 'gpg.program=false', 'gpg.openpgp.program=false', 'gpg.ssh.program=false', 'gpg.x509.program=false'];

/** The command line for an allowed `args`: no pager, no hook or signature program, and the subcommand's no-program options. */
export function gitCommandLine(args: string[]): string[] {
    const [command, ...rest] = args;
    return [...NO_PROGRAM_CONFIG.flatMap(setting => ['-c', setting]), '--no-pager', command, ...(NO_PROGRAMS[command] ?? []), ...rest];
}

/**
 * The environment git runs in: the caller's, without any `GIT_*` variable (one can name a program, a config or another
 * repository) and without the caller's secrets (judge-env.ts `secretVariables`): git needs none to read history.
 */
export function gitEnvironment(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
    const secrets = new Set(secretVariables('git', env));
    return Object.fromEntries(Object.entries(env).filter(([name]) => !/^GIT_/i.test(name) && !secrets.has(name)));
}

/**
 * Why `args` may not run in the repository at `cwd` (undefined when they may). `inside` gives a path's real location
 * when it is inside the repository or the review's inputs, else nothing.
 */
export function gitRefusal(args: string[], cwd: string, inside: (p: string) => string | undefined): string | undefined {
    const [command, ...rest] = args;
    const spec = command ? SUBCOMMANDS[command] : undefined;
    if (!spec) return `only git ${GIT_SUBCOMMANDS.join(', ')} (search the files with the search tool)`;
    if (rest.some(arg => arg.includes('\0'))) return 'an argument holds a NUL character';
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
 * reads git's own objects, so its path part is checked for a step up too. Every argument, `<rev>:<path>` included, is
 * also checked on disk: a working-tree link named `a:b` is a path to `blame`, and on Windows `C:Users/…` is a
 * drive-relative path. A name that is not on disk is a revision.
 */
function leavesRepository(arg: string, cwd: string, inside: (p: string) => string | undefined): boolean {
    const objectPath = /^[^:\\/]+:(.*)$/.exec(arg)?.[1];
    const candidate = objectPath ?? arg;
    if (path.isAbsolute(candidate) || path.win32.isAbsolute(candidate) || candidate.startsWith('~') || /(^|[\\/])\.\.([\\/]|$)/.test(candidate)) return true;
    if (inside(arg)) return false;
    try {
        fs.lstatSync(path.resolve(cwd, arg));
        return true; // on disk, yet not inside: a link out
    } catch {
        return false; // not on disk: a revision
    }
}
