/**
 * The unscoped npm package `rigour` belongs to someone else: `npx rigour …` downloads and runs their code. Everything
 * Rigour ships or documents names the scoped package (`npx @rigour-labs/cli …`), or the installed `rigour` binary
 * where an install is meant (`npx --no-install rigour` runs only a local install, never a download).
 */
import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '..', '..', '..');
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'studio-dist', '.pnpm-store', 'coverage', '.rigour']);
const TEXT = /\.(?:[cm]?[jt]sx?|md|mdx|ya?ml|json|sh|txt|html|svg)$/;
/** A package runner or installer, its own flags that still download, then the bare name `rigour`. */
const UNSCOPED = /\b(?:npx|pnpx|bunx|pnpm dlx|yarn dlx|npm (?:exec|i|install|add))\s+(?:(?:-y|--yes|-g|--global|-D|--save-dev)\s+)*rigour(?![\w@/-])/;

/** Every shipped or documented text file, tests left out (a test may hold an old command to prove it is migrated). */
function files(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return SKIP_DIRS.has(entry.name) ? [] : files(full);
        return TEXT.test(entry.name) && !/\.test\.[cm]?[jt]sx?$/.test(entry.name) && entry.name !== 'pnpm-lock.yaml' ? [full] : [];
    });
}

describe('package names', () => {
    it('flags the forms that would download the unscoped package', () => {
        for (const bad of ['npx rigour init', 'npx -y rigour setup', 'npm i -g rigour', 'pnpm dlx rigour review', 'Run `npx rigour`.']) expect(bad).toMatch(UNSCOPED);
        for (const good of ['npx @rigour-labs/cli setup', 'npx -y @rigour-labs/cli@7.6.0 review', 'npx --no-install rigour review', 'npx rigour-scan', 'rigour setup']) expect(good).not.toMatch(UNSCOPED);
    });

    it('never tells anyone to run the unscoped `rigour` package', () => {
        const offenders = files(ROOT).flatMap(file => fs.readFileSync(file, 'utf8').split('\n')
            .map((line, i) => UNSCOPED.test(line) ? `${path.relative(ROOT, file)}:${i + 1}: ${line.trim()}` : '')
            .filter(Boolean));
        expect(offenders).toEqual([]);
    });
});
