/**
 * `rigour check <paths>`, `rigour scan <paths>`, and `--files` of `rigour review` and `rigour brief`: a path in a repository of another profile than the one this run
 * applied is never checked here, since its findings would be kept in this profile's home. Each is refused in one line;
 * the rest are checked. When every path asked for is refused, the run exits non-zero, having checked nothing.
 */
import { foreignPaths } from '@rigour-labs/core/profile';

export function ownPathsOrExit(cwd: string, paths: string[]): string[] {
    if (paths.length === 0) return paths;
    const foreign = foreignPaths(cwd, paths);
    for (const { path, reason } of foreign) process.stderr.write(`Not checked: ${path}. ${reason}\n`);
    const refused = new Set(foreign.map(f => f.path));
    const own = paths.filter(p => !refused.has(p));
    if (own.length === 0) process.exit(1);
    return own;
}

/** A comma-separated `--files` list with every path of another profile's repository refused as above; undefined stays undefined. */
export function ownFileListOrExit(cwd: string, list: string | undefined): string | undefined {
    if (list === undefined) return list;
    return ownPathsOrExit(cwd, list.split(',').map(f => f.trim()).filter(Boolean)).join(',');
}
