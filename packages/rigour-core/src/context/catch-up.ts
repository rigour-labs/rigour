/**
 * After a pull or a switch of branch that changed more files than a briefing can wait for, the index is brought up to
 * date by one process of its own. The briefing meanwhile reads the index as it is: what it names is looked up in its
 * file first, so nothing stale is said, only something new missed.
 */
import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { besideIndex } from '../pattern-index/index-changes.js';
import { getDefaultIndexPath } from '../pattern-index/index-store.js';

/** A run this old was killed: another may start. */
const GIVEN_UP_MS = 10 * 60 * 1000;

const claimPath = (cwd: string) => besideIndex(getDefaultIndexPath(cwd), 'catching-up');

/** Takes the one place there is for a run; false while another has it. */
export function beginCatchUp(cwd: string): boolean {
    const claim = claimPath(cwd);
    try {
        const since = fs.statSync(claim, { throwIfNoEntry: false })?.mtimeMs;
        if (since !== undefined && Date.now() - since > GIVEN_UP_MS) fs.rmSync(claim, { force: true });
        fs.mkdirSync(path.dirname(claim), { recursive: true });
        fs.writeFileSync(claim, String(process.pid), { flag: 'wx' });
        return true;
    } catch {
        return false;
    }
}

export const endCatchUp = (cwd: string): void => fs.rmSync(claimPath(cwd), { force: true });

export function catchUpInBackground(cwd: string): void {
    const worker = fileURLToPath(new URL('./catch-up-worker.js', import.meta.url));
    if (!fs.existsSync(worker) || !beginCatchUp(cwd)) return;
    const child = spawn(process.execPath, [worker, cwd], { cwd, detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => endCatchUp(cwd)); // no process could be started: the next briefing tries again
    child.unref();
}
