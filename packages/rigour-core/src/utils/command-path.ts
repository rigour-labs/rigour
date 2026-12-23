/**
 * The PATH a review finds its programs on: git, gh, the judges' CLIs, their sandbox. `npx @rigour-labs/cli` and `pnpm exec`
 * put the checkout's own node_modules/.bin first, and a change can commit a program there under any of those names, which
 * would run as the person and outside every sandbox. So no folder of the checkout stays on it, and none relative to
 * where a command starts.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';

/** This process, and all it starts, finds programs only outside the checkout `cwd` is in from now on. */
export function leaveCheckoutOffPath(cwd: string): void {
    const start = real(cwd);
    const root = checkoutOf(start) ?? start;
    // A home folder that is a repository itself (dotfiles) holds the person's own programs: only node_modules goes there.
    const home = root === real(os.homedir());
    const inCheckout = (dir: string) => [dir, real(dir)].some(at => holds(root, at) && (!home || at.split(path.sep).includes('node_modules')));
    if (process.env.PATH) process.env.PATH = process.env.PATH.split(path.delimiter).filter(dir => path.isAbsolute(dir) && !inCheckout(dir)).join(path.delimiter);
}

function checkoutOf(dir: string): string | undefined {
    for (let at = dir; ; at = path.dirname(at)) {
        if (fs.existsSync(path.join(at, '.git'))) return at;
        if (path.dirname(at) === at) return undefined;
    }
}

function holds(root: string, at: string): boolean {
    const rel = path.relative(root, at);
    return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

function real(p: string): string {
    try {
        return fs.realpathSync.native(p);
    } catch {
        return path.resolve(p);
    }
}
