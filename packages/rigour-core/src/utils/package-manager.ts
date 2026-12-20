/**
 * The package manager a project installs with, read from its lockfile, so Rigour runs the project's scripts and names
 * its install command the way the project does: `pnpm run typecheck` in a pnpm repository, never `npm run`.
 */
import fs from 'fs';
import path from 'path';

export type PackageManager = 'pnpm' | 'yarn' | 'bun' | 'npm';

/** Lockfiles by the manager that writes them, in the order one is chosen when a project has several. */
const LOCKFILES: Array<[string, PackageManager]> = [
    ['pnpm-lock.yaml', 'pnpm'], ['yarn.lock', 'yarn'], ['bun.lockb', 'bun'], ['bun.lock', 'bun'], ['package-lock.json', 'npm'], ['npm-shrinkwrap.json', 'npm'],
];

/** The project's package manager: its lockfile's, else package.json's `packageManager` (corepack), else npm. */
export function packageManagerOf(cwd: string): PackageManager {
    const locked = LOCKFILES.find(([file]) => fs.existsSync(path.join(cwd, file)));
    if (locked) return locked[1];
    try {
        const declared = String(JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8'))?.packageManager ?? '');
        const name = declared.split('@')[0];
        if (name === 'pnpm' || name === 'yarn' || name === 'bun' || name === 'npm') return name;
    } catch {
        // no package.json, or not JSON: npm, as Node ships it
    }
    return 'npm';
}

/** How the project installs its dependencies, as a person types it. */
export function installCommandOf(cwd: string): string {
    return `${packageManagerOf(cwd)} install`;
}

/** A package.json script run quietly with the project's own manager: the program and its arguments. */
export function scriptCommand(cwd: string, script: string): { bin: string; args: string[] } {
    const manager = packageManagerOf(cwd);
    const bin = process.platform === 'win32' && manager !== 'bun' ? `${manager}.cmd` : manager;
    // Yarn 2+ has no --silent on `run`, and Yarn 1 prints little without it: run the script plainly there.
    return { bin, args: manager === 'yarn' ? ['run', script] : ['run', '--silent', script] };
}

/** Whether the project declares dependencies and has not installed them: a package.json with any, and no node_modules. */
export function dependenciesMissing(cwd: string): boolean {
    let manifest: { dependencies?: object; devDependencies?: object };
    try {
        manifest = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8'));
    } catch {
        return false;
    }
    const declares = Object.keys(manifest?.dependencies ?? {}).length + Object.keys(manifest?.devDependencies ?? {}).length > 0;
    // Yarn Plug'n'Play installs without node_modules: its .pnp.cjs (or .pnp.js) is the sign that it did.
    return declares && !['node_modules', '.pnp.cjs', '.pnp.js'].some(name => fs.existsSync(path.join(cwd, name)));
}
