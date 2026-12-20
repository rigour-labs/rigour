/**
 * Build output a relative import can point into (`../dist/index.js`, `./.svelte-kit/types`): a folder a build writes,
 * which is usually git-ignored and absent from a fresh checkout or CI. An import into it that does not resolve is a
 * note, never a block: the file appears when the project is built. A folder of that name that git tracks is source,
 * and an import into it that does not resolve still blocks.
 */
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';

const BUILD_OUTPUT = new Set([
    'dist', 'build', 'out', 'lib-dist', 'storybook-static',
    '.svelte-kit', '.next', '.nuxt', '.output', '.astro', '.vercel', '.netlify', '.wrangler', '.turbo', '.docusaurus',
]);

const GIT_TIMEOUT_MS = 5_000;

/**
 * The build output folder (relative to `cwd`) a relative import from `fromFile` points into, when that folder is
 * absent or git-ignored; null when the import points nowhere such, or into a folder of that name that is present and
 * not ignored (source that happens to be called `build`).
 */
export function unbuiltOutputFolder(cwd: string, fromFile: string, importPath: string): string | null {
    const target = path.relative(cwd, path.resolve(cwd, path.dirname(fromFile), importPath)).replace(/\\/g, '/');
    if (!target || target === '..' || target.startsWith('../') || path.isAbsolute(target)) return null;
    const parts = target.split('/');
    const at = parts.findIndex(part => BUILD_OUTPUT.has(part));
    if (at < 0) return null;
    const folder = parts.slice(0, at + 1).join('/');
    return !fs.existsSync(path.join(cwd, folder)) || gitIgnored(cwd, folder) ? folder : null;
}

/** Whether git ignores the folder; false when git cannot say (not a repository, a timeout). */
function gitIgnored(cwd: string, folder: string): boolean {
    const result = spawnSync('git', ['check-ignore', '-q', '--', `${folder}/`], { cwd, timeout: GIT_TIMEOUT_MS });
    return result.status === 0 && !result.error;
}
