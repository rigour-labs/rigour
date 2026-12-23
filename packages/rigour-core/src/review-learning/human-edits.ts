/**
 * A person editing what an agent wrote is the strongest sign there is of how the team wants it. The after-edit hook
 * records each file as the agent left it (recordAgentWrites); a recorded file that now says something else (never only
 * laid out differently, same-code.ts) and that the person at this machine changed, committed or not (made-here.ts), is
 * a correction (captureHumanEdits): a question for the person, never a lesson by itself (corrections.ts).
 *
 * Looked for before the agent edits the file again or commits, when it stops, and at the push. Each edit is taken once.
 * The agent's writes stay in this machine's local state (utils/local-state.ts).
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { compactDiff } from '../review/stories.js';
import { assertOwnRepository } from '../utils/profile.js';
import { checkoutTop, localStatePath } from '../utils/local-state.js';
import { addCorrections, type FoundCorrection } from './corrections.js';
import { branchNow, broughtBy, gitText, type WrittenAt } from './made-here.js';
import { sameCode } from './same-code.js';

const DIR = 'agent-writes';
const MAX_FILE_BYTES = 200_000;
/** An edit made this long after the agent's write is ordinary work on the file, not a correction of it. */
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

interface AgentWrite extends WrittenAt { content: string }

const recordPath = (cwd: string, file: string) => path.join(localStatePath(cwd, DIR), `${crypto.createHash('sha256').update(file).digest('hex').slice(0, 16)}.json`);
const headOf = (cwd: string) => gitText(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD'])?.trim() || undefined;

/** Each file as the agent just left it (repository-relative paths). */
export function recordAgentWrites(cwd: string, files: string[]): void {
    if (!assertOwnRepository(cwd)) return;
    const head = headOf(cwd);
    const branch = branchNow(cwd);
    for (const file of files) {
        try {
            const content = fs.readFileSync(path.join(cwd, file), 'utf8');
            if (content.length > MAX_FILE_BYTES) continue;
            fs.mkdirSync(localStatePath(cwd, DIR), { recursive: true });
            fs.writeFileSync(recordPath(cwd, file), JSON.stringify({ file, content, ...(head ? { head } : {}), ...(branch ? { branch } : {}), at: new Date().toISOString() } satisfies AgentWrite));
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

/** What a person changed in one recorded file; undefined when it is the agent's still, or not a person's to learn from. */
function correctionIn(cwd: string, record: string, head: () => string | undefined): FoundCorrection | undefined {
    const write = readWrite(record);
    let now: string | undefined;
    try {
        now = write && fs.readFileSync(path.join(cwd, write.file), 'utf8');
    } catch {
        // deleted since
    }
    if (write && now === write.content) return undefined;
    const drop = () => fs.rmSync(record, { force: true }); // taken once, whatever it was
    if (!write || now === undefined || Date.now() - Date.parse(write.at) > MAX_AGE_MS || sameCode(write.file, write.content, now)) {
        drop();
        return undefined;
    }
    const by = broughtBy(cwd, write, now, head());
    if (by === 'elsewhere') return undefined;
    drop();
    return by === 'person' ? { file: write.file, diff: compactDiff(write.content, now), writtenAt: write.at } : undefined;
}

/** The same for one file an agent is about to write again, by its absolute path, in the checkout that holds it. */
export function captureEditOf(file: string): number {
    const top = checkoutTop(path.dirname(file));
    return top && assertOwnRepository(top) ? captureHumanEdits(top, path.relative(top, file).split(path.sep).join('/')) : 0;
}

/**
 * Takes the files a person changed since the agent last wrote them as corrections, for the person to be asked about;
 * `only` looks at one file (repository-relative). Returns how many were new.
 */
export function captureHumanEdits(cwd: string, only?: string): number {
    const looked = only === undefined ? records(cwd) : [recordPath(cwd, only)].filter(record => fs.existsSync(record));
    let head: { sha?: string } | undefined;
    const found = looked.map(record => correctionIn(cwd, record, () => (head ??= { sha: headOf(cwd) }).sha)).filter((c): c is FoundCorrection => !!c);
    return found.length ? addCorrections(cwd, found) : 0;
}
