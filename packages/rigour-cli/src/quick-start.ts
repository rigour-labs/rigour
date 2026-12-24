/**
 * What keeps a hook from costing an agent a second each time: Rigour is some six hundred modules, which Node reads and
 * compiles anew in every process. Loaded before the rest of Rigour (bin.ts), so it needs nothing of it but its profile.
 */
import { spawn } from 'child_process';
import fs from 'fs';
import module from 'module';
import os from 'os';
import path from 'path';

/** Set in the process that finishes a hook in the background, so it does not start another. */
const DEFERRED = 'RIGOUR_HOOK_DEFERRED';

/** Rigour's folder in `base`, or `base` when it is that folder already: as user-state.ts reads RIGOUR_HOME. */
function homeOf(base: string): string {
    const inside = path.join(base, '.rigour');
    return path.basename(path.resolve(base)) === '.rigour' && !fs.existsSync(inside) ? base : inside;
}

/**
 * Keeps what Node compiled for the next process, in a folder of Rigour's home and never a shared temporary one, where
 * another user could leave code for it to run. A folder per version; the others are removed. Best effort: in an agent's
 * sandbox, or on a Node without it, Rigour only starts as slowly as before.
 */
export function keepCompiled(version: string, home = homeOf(process.env.RIGOUR_HOME || os.homedir())): void {
    const all = path.join(home, 'compiled');
    const mine = path.join(all, version.replace(/[^\w.-]/g, '_'));
    try {
        if (!fs.existsSync(home)) return; // no home of Rigour's yet: starting a command is no reason to make one
        if (!fs.existsSync(mine)) {
            fs.rmSync(all, { recursive: true, force: true });
            fs.mkdirSync(mine, { recursive: true, mode: 0o700 });
        }
        module.enableCompileCache?.(mine);
    } catch { /* started without it */ }
}

/** Whether nothing the agent waits for comes of this hook: a file it is about to read is only noted, for Studio's context savings. */
export function onlyNotes(args: string[], stdin: string | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
    if (!stdin || env[DEFERRED] || args[1] !== 'check' || args[args.indexOf('--mode') + 1] !== 'dlp') return false;
    try {
        const { hook_event_name: event, tool_name: tool } = JSON.parse(stdin) ?? {};
        return event === 'PreToolUse' && tool === 'Read';
    } catch {
        return false;
    }
}

/** Where to start it: outside the repository when the payload says which one it is, since on Windows a folder a process runs in cannot be moved or deleted. */
export function startIn(stdin: string): string {
    const { cwd } = JSON.parse(stdin);
    return typeof cwd === 'string' && path.isAbsolute(cwd) ? os.homedir() : process.cwd();
}

/** Runs the same hook in a process of its own and does not wait for it. False when it could not be started. */
export async function runInBackground(bin: string, args: string[], stdin: string): Promise<boolean> {
    return new Promise(resolve => {
        const child = spawn(process.execPath, [bin, ...args], { cwd: startIn(stdin), detached: true, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'], env: { ...process.env, [DEFERRED]: '1' } });
        child.once('error', () => resolve(false));
        child.stdin.once('error', () => resolve(false));
        child.stdin.end(stdin, () => {
            child.unref();
            resolve(true);
        });
    });
}
