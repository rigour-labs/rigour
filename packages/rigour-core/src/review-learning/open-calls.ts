/**
 * The shell calls an agent started here: one file each, holding when it started, from before the call until the hook
 * after it took what it wrote. One that stays was interrupted, still runs, or was left running in the background, and
 * what a file says that was written meanwhile may be its work: nobody can tell, so it is not taken for a person's.
 */
import fs from 'fs';
import path from 'path';
import { repoStateDir } from '../utils/user-state.js';

const DIR = 'tool-calls';
/** How long after its start such a call may have written: past the longest a tool lets a command run in the foreground. */
const MAY_WRITE_MS = 10 * 60 * 1000;
const FORGOTTEN_MS = 24 * 60 * 60 * 1000;

/** Where a call's start is kept, outside the repository. */
export const toolCallFile = (repo: string, id: string): string => path.join(repoStateDir(repo), DIR, id);

/** Whether a file written at `mtimeMs` may have been written by a call nobody saw the end of. */
export function mayBeAnOpenCalls(repo: string, mtimeMs: number): boolean {
    const dir = path.dirname(toolCallFile(repo, 'x'));
    let names: string[] = [];
    try {
        names = fs.readdirSync(dir);
    } catch {
        // no call was ever recorded here
    }
    return names.some(name => {
        try {
            const start = Number(fs.readFileSync(path.join(dir, name), 'utf8'));
            if (Date.now() - start > FORGOTTEN_MS) fs.rmSync(path.join(dir, name), { force: true });
            return mtimeMs >= start && mtimeMs <= start + MAY_WRITE_MS;
        } catch {
            return false; // taken by its own hook meanwhile
        }
    });
}
