/**
 * A tool call naming files (`files`, `file`) in a repository of another profile than the one this server started with is
 * refused, as a call for that repository is (index.ts): checking them here would keep their findings in this profile's
 * home, and answer with this profile's lessons.
 */
import { foreignPaths, profileMismatch } from '@rigour-labs/core/profile';

export function foreignPathsNote(cwd: string, args: unknown): string | null {
    const given = args as { files?: unknown; file?: unknown } | undefined;
    const paths = [...(Array.isArray(given?.files) ? given.files : []), given?.file].filter((p): p is string => typeof p === 'string' && p.length > 0);
    if (paths.length === 0) return null;
    const foreign = foreignPaths(cwd, paths, root => profileMismatch(root));
    if (foreign.length === 0) return null;
    return `${foreign.map(f => f.path).join(', ')}: ${foreign[0].reason}`;
}
