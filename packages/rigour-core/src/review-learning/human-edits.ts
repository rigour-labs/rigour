/**
 * A person editing what an agent wrote is the strongest sign there is of how the team wants it. The after-edit hook
 * records each file as the agent left it (recordAgentWrites); a recorded file that now says something else (never only
 * laid out differently, same-code.ts) and that the person at this machine changed, committed or not (made-here.ts), is
 * a correction (captureHumanEdits): a question for the person, never a lesson by itself (corrections.ts).
 *
 * Looked for before the agent edits the file again or commits, when it stops, and at the push. Each edit is taken once.
 * What nobody can be credited with (an agent's edit not told yet, a command left running) is not a person's.
 * A file outside the repository (a temporary file, one in the home folder) says nothing about how its code is written.
 * The agent's writes stay in this machine's local state (utils/local-state.ts), for this user alone; a file that holds
 * credentials, or that git ignores, is never kept, and a change with a credential in it is never learned from.
 */
import { spawnSync } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { redactDeep } from '../review/reviewer/redact.js';
import { compactDiff } from '../review/stories.js';
import { writeJsonAtomic } from '../utils/file-lock.js';
import { assertOwnRepository } from '../utils/profile.js';
import { checkoutTop, localStatePath } from '../utils/local-state.js';
import { isSecretFile } from '../utils/secret-files.js';
import { addCorrections, type FoundCorrection } from './corrections.js';
import { branchNow, broughtBy, headNow, type WrittenAt } from './made-here.js';
import { mayBeAnOpenCalls } from './open-calls.js';
import { sameCode } from './same-code.js';

const DIR = 'agent-writes';
const MAX_FILE_BYTES = 200_000;
/** An edit made this long after the agent's write is ordinary work on the file, not a correction of it. */
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
/** How long the hook after an edit may take to record it: a file written this recently, by an edit just announced, may be the agent's. */
const TOLD_WITHIN_MS = 60_000;

interface AgentWrite extends WrittenAt {
    content: string;
    /** The agent is about to write the file again. */
    pending?: boolean;
}

const recordPath = (cwd: string, file: string) => path.join(localStatePath(cwd, DIR), `${crypto.createHash('sha256').update(file).digest('hex').slice(0, 16)}.json`);
const keep = (record: string, write: AgentWrite): void => {
    fs.mkdirSync(path.dirname(record), { recursive: true, mode: 0o700 });
    writeJsonAtomic(record, write, 0o600);
};

/** Whether a path, relative to the top of the checkout, is one of the repository's own files. */
const inRepository = (file: string): boolean => !path.isAbsolute(file) && !path.win32.isAbsolute(file) && !['..', '.git'].includes(path.posix.normalize(file).split('/')[0]);

/** Of these files, those to keep: none outside the repository (one makes git refuse them all), none that holds credentials by its name or that git ignores, and none when git cannot say. */
function keepable(cwd: string, files: string[]): string[] {
    const named = files.filter(file => inRepository(file) && !isSecretFile(file));
    if (!named.length) return [];
    const asked = spawnSync('git', ['check-ignore', '-z', '--stdin'], { cwd, encoding: 'utf8', input: named.join('\0'), timeout: 10_000 });
    if (asked.status !== 0 && asked.status !== 1) return [];
    const ignored = new Set(asked.stdout.split('\0'));
    return named.filter(file => !ignored.has(file));
}

/** Each file as the agent just left it (repository-relative paths). */
export function recordAgentWrites(cwd: string, files: string[]): void {
    if (!assertOwnRepository(cwd)) return;
    const kept = keepable(cwd, files);
    if (!kept.length) return;
    const head = headNow(cwd);
    const branch = branchNow(cwd);
    for (const file of kept) {
        try {
            const content = fs.readFileSync(path.join(cwd, file), 'utf8');
            if (content.length > MAX_FILE_BYTES) continue;
            keep(recordPath(cwd, file), { file, content, ...(head ? { head } : {}), ...(branch ? { branch } : {}), at: new Date().toISOString() });
        } catch {
            // a file the agent deleted or cannot be read: nothing to compare later
        }
    }
}

function readWrite(record: string): AgentWrite | undefined {
    try {
        return JSON.parse(fs.readFileSync(record, 'utf8')) as AgentWrite;
    } catch {
        return undefined;
    }
}

function records(cwd: string): string[] {
    const dir = localStatePath(cwd, DIR);
    try {
        return fs.readdirSync(dir).map(name => path.join(dir, name));
    } catch {
        return [];
    }
}

/**
 * Records again, as they are now, the files an agent's commit may have changed on their way in (a commit hook that
 * fixes what is staged): what the agent committed is the agent's. The hook before the commit has taken a person's edits.
 */
export function recordAfterAgentCommit(cwd: string): void {
    const files = records(cwd).map(record => readWrite(record)?.file).filter((file): file is string => !!file);
    if (files.length) recordAgentWrites(cwd, files);
}

/** Whether the lines only one of the two has hold a credential, whole: the kept diff may cut one short. */
function changesCredential(before: string, after: string): boolean {
    const [a, b] = [before, after].map(text => new Set(text.split('\n')));
    const changed = [...[...a].filter(line => !b.has(line)), ...[...b].filter(line => !a.has(line))];
    return redactDeep(changed.join('\n')).count > 0;
}

/** What a person changed in one recorded file; undefined when it is the agent's still, or not a person's to learn from. */
function correctionIn(cwd: string, record: string, head: () => string | undefined): FoundCorrection | undefined {
    const write = readWrite(record);
    const drop = () => fs.rmSync(record, { force: true }); // taken once, whatever it was
    if (write && (!inRepository(write.file) || isSecretFile(write.file))) { // kept by an earlier version
        drop();
        return undefined;
    }
    let now: string | undefined;
    let writtenAt = 0;
    try {
        const file = write && path.join(cwd, write.file);
        now = file && fs.readFileSync(file, 'utf8');
        writtenAt = file ? fs.statSync(file).mtimeMs : 0;
    } catch {
        // deleted since
    }
    if (write && now === write.content) return undefined;
    if (write?.pending && Date.now() - writtenAt < TOLD_WITHIN_MS) return undefined; // the hook after the edit has yet to say so
    if (!write || now === undefined || Date.now() - Date.parse(write.at) > MAX_AGE_MS || sameCode(write.file, write.content, now)) {
        drop();
        return undefined;
    }
    const by = broughtBy(cwd, write, now, head());
    if (by === 'elsewhere') return undefined;
    if (by === 'person' && mayBeAnOpenCalls(cwd, writtenAt)) {
        recordAgentWrites(cwd, [write.file]); // what a person changes from here on is theirs again
        return undefined;
    }
    drop();
    if (by === 'person' && changesCredential(write.content, now)) return undefined;
    return by === 'person' ? { file: write.file, diff: compactDiff(write.content, now), writtenAt: write.at } : undefined;
}

/** The same for one file an agent is about to write again, by its absolute path, in the checkout that holds it. */
export function captureEditOf(file: string): number {
    const top = checkoutTop(path.dirname(file));
    if (!top || !assertOwnRepository(top)) return 0;
    const rel = path.relative(top, file).split(path.sep).join('/');
    const found = captureHumanEdits(top, rel);
    const write = readWrite(recordPath(top, rel));
    if (write) keep(recordPath(top, rel), { ...write, pending: true });
    return found;
}

/**
 * Takes the files a person changed since the agent last wrote them as corrections, for the person to be asked about;
 * `only` looks at one file (repository-relative). Returns how many were new.
 */
export function captureHumanEdits(cwd: string, only?: string): number {
    const looked = only === undefined ? records(cwd) : [recordPath(cwd, only)].filter(record => fs.existsSync(record));
    let head: { sha?: string } | undefined;
    const found = looked.map(record => correctionIn(cwd, record, () => (head ??= { sha: headNow(cwd) }).sha)).filter((c): c is FoundCorrection => !!c);
    return found.length ? addCorrections(cwd, found) : 0;
}
