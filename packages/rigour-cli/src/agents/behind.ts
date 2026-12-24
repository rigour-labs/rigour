/** Starts work an agent's session never waits for: a process of its own, which outlives the hook that started it. */
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';

/** `worker`: a file of this folder, run with the repository as its argument. Never fails: the session goes on without it. */
export function runBehind(worker: 'team-fetch-worker' | 'habits-worker', cwd: string): void {
    try {
        const child = spawn(process.execPath, [fileURLToPath(new URL(`./${worker}.js`, import.meta.url)), cwd], { detached: true, stdio: 'ignore', windowsHide: true });
        child.on('error', () => undefined);
        child.unref();
    } catch {
        // tried again when it is next due
    }
}
