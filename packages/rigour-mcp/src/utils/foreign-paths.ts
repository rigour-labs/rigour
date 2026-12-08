/**
 * A tool call naming paths in a repository of another profile than the one this server started with is refused, as a
 * call for that repository is (index.ts): acting on them here would keep their findings or index in this profile's home
 * or their repository, and answer with this profile's lessons. Every argument a tool takes a path in is read.
 */
import { foreignPaths, profileMismatch } from '@rigour-labs/core/profile';

/** The arguments that hold one path, or a list of them. */
const PATH_ARGS = ['file', 'output', 'target'] as const;
const PATH_LIST_ARGS = ['files', 'filesChanged', 'filesInScope'] as const;

export function foreignPathsNote(cwd: string, args: unknown): string | null {
    const given = (args ?? {}) as Record<string, unknown>;
    const lists = PATH_LIST_ARGS.flatMap(name => (Array.isArray(given[name]) ? given[name] as unknown[] : []));
    const paths = [...lists, ...PATH_ARGS.map(name => given[name])].filter((p): p is string => typeof p === 'string' && p.length > 0);
    if (paths.length === 0) return null;
    const foreign = foreignPaths(cwd, paths, root => profileMismatch(root));
    if (foreign.length === 0) return null;
    return `${foreign.map(f => f.path).join(', ')}: ${foreign[0].reason}`;
}
