/**
 * Rigour's own files as the team has them: at the commit this branch left main at, and on main itself at what was last
 * fetched from the remote (HEAD where there is none). An agent can write the working tree and commit it; neither
 * reaches this, so a decision found only here in the checkout needs a person's record (decisions.ts).
 *
 * Asked on every edit, so what git answered is kept outside the repository with the state of the refs it was read at,
 * and git is asked again only when one of them moved.
 */
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { branchBase } from '../gates/logic-drift-git-base.js';
import { writeJsonAtomic } from '../utils/file-lock.js';
import { checkoutGitDir, commonGitDir } from '../utils/local-state.js';
import { assertOwnRepository } from '../utils/profile.js';
import { repoStateDir } from '../utils/user-state.js';

const FILE = 'team-base.json';
/** A longer file is read from git each time. */
const KEPT_CHARS = 500_000;

interface TeamBase { stamp?: string; base?: string; texts: Record<string, string | null> }

/** Everything that moves when a commit is made, a branch switched or the remote fetched; undefined when git keeps no log of HEAD to tell by. */
function refStamp(cwd: string): string | undefined {
    const own = checkoutGitDir(cwd);
    const common = commonGitDir(cwd);
    if (!own || !common) return undefined;
    const seen = (file: string) => {
        try {
            const stat = fs.statSync(file);
            return `${stat.mtimeMs}:${stat.size}`;
        } catch {
            return '-';
        }
    };
    const log = seen(path.join(own, 'logs', 'HEAD'));
    if (log === '-') return undefined;
    const remote = process.env.GITHUB_BASE_REF ?? '';
    const refs = ['refs/heads/main', 'refs/heads/master', ...['main', 'master', ...(remote ? [remote] : [])].map(name => `refs/remotes/origin/${name}`), 'packed-refs', 'FETCH_HEAD', 'shallow'];
    try {
        return [remote, fs.readFileSync(path.join(own, 'HEAD'), 'utf8').trim(), log, ...refs.map(ref => seen(path.join(common, ref)))].join(' ');
    } catch {
        return undefined;
    }
}

function git(cwd: string, args: string[]): string | undefined {
    try {
        return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000, maxBuffer: 16 * 1024 * 1024 });
    } catch {
        return undefined;
    }
}

function baseCommitOf(cwd: string): string | undefined {
    const branch = branchBase(cwd);
    if (branch?.onMain && branch.mainRef.startsWith('refs/remotes/')) return git(cwd, ['merge-base', 'HEAD', branch.mainRef])?.trim() || branch.base;
    return branch?.base ?? (git(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD'])?.trim() || undefined);
}

const storeFile = (cwd: string) => path.join(repoStateDir(cwd), FILE);

function known(cwd: string, stamp: string | undefined): TeamBase {
    try {
        const read = JSON.parse(fs.readFileSync(storeFile(cwd), 'utf8')) as TeamBase;
        if (stamp && read.stamp === stamp && read.texts) return read;
    } catch {
        // not asked yet
    }
    return { ...(stamp ? { stamp } : {}), base: baseCommitOf(cwd), texts: {} };
}

/** The commit the team's copy is read at; undefined where nothing is committed yet. */
export const teamBase = (cwd: string): string | undefined => known(cwd, refStamp(cwd)).base;

/** A file (relative to `cwd`) as the team has it: null when it has none, undefined where nothing is committed to compare with. */
export function teamText(cwd: string, rel: string): string | null | undefined {
    const stamp = refStamp(cwd);
    const kept = known(cwd, stamp);
    if (!kept.base) return undefined;
    if (rel in kept.texts) return kept.texts[rel];
    const text = git(cwd, ['show', `${kept.base}:./${rel.split(path.sep).join('/')}`]) ?? null;
    if (stamp && (text?.length ?? 0) <= KEPT_CHARS && assertOwnRepository(cwd)) {
        try {
            fs.mkdirSync(path.dirname(storeFile(cwd)), { recursive: true, mode: 0o700 });
            writeJsonAtomic(storeFile(cwd), { ...kept, texts: { ...kept.texts, [rel]: text } }, 0o600);
        } catch {
            // asked again next time
        }
    }
    return text;
}
