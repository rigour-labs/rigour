/**
 * After a pull or a switch of branch that changed more files than a briefing can wait for, the index is brought up to
 * date by one process of its own. The briefing meanwhile reads the index as it is: what it names is looked up in its
 * file first, so nothing stale is said, only something new missed.
 */
import { spawn } from 'child_process';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { beginCatchUp, endCatchUp } from './catch-up-claim.js';

export function catchUpInBackground(cwd: string): void {
    const worker = fileURLToPath(new URL('./catch-up-worker.js', import.meta.url));
    if (!fs.existsSync(worker) || !beginCatchUp(cwd)) return;
    const child = spawn(process.execPath, [worker, cwd], { cwd, detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => endCatchUp(cwd)); // no process could be started: the next briefing tries again
    child.unref();
}
