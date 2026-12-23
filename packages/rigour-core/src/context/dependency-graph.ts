import fs from 'fs-extra';
import path from 'path';
import type { PatternIndex } from '../pattern-index/types.js';
import { localStatePath } from '../utils/local-state.js';
import { writeWhole } from '../utils/write-whole.js';

export interface DependencyGraph {
    version: 1;
    generatedAt: string;
    nodes: string[];
    edges: Array<{ from: string; to: string }>;
}

const IMPORT_PATTERNS = [
    /(?:import|export)\s+(?:[^'"\n]+?\s+from\s+)?['"]([^'"]+)['"]/g,
    /require\(\s*['"]([^'"]+)['"]\s*\)/g,
    /from\s+([\w.]+)\s+import\s+/g,
];

function resolveImport(from: string, specifier: string, files: Set<string>): string | null {
    if (!specifier.startsWith('.') && !specifier.startsWith('/')) return null;
    const base = path.posix.normalize(path.posix.join(path.posix.dirname(from), specifier));
    const candidates = [base, `${base}.ts`, `${base}.tsx`, `${base}.js`, `${base}.jsx`, `${base}.py`];
    for (const indexName of ['index.ts', 'index.tsx', 'index.js', 'index.jsx']) {
        candidates.push(path.posix.join(base, indexName));
    }
    return candidates.find((candidate) => files.has(candidate)) ?? null;
}

function importsFrom(content: string): string[] {
    const imports = new Set<string>();
    for (const pattern of IMPORT_PATTERNS) {
        pattern.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = pattern.exec(content)) !== null) imports.add(match[1]);
    }
    return [...imports];
}

async function buildDependencyGraph(cwd: string, index: PatternIndex): Promise<DependencyGraph> {
    const files = new Set(index.files.map((file) => file.path.split(path.sep).join('/')));
    const edges: DependencyGraph['edges'] = [];

    for (const from of files) {
        try {
            const content = await fs.readFile(path.join(cwd, from), 'utf8');
            for (const specifier of importsFrom(content)) {
                const to = resolveImport(from, specifier, files);
                if (to) edges.push({ from, to });
            }
        } catch {
            // A disappearing file is handled by the next incremental index update.
        }
    }

    const graph: DependencyGraph = {
        version: 1,
        generatedAt: new Date().toISOString(),
        nodes: [...files],
        edges,
    };
    writeWhole(localStatePath(cwd, 'dependency-graph.json'), JSON.stringify(graph));
    return graph;
}

/** The graph kept for the index, with the files read again since it was written; built where there is none. */
export async function currentDependencyGraph(cwd: string, index: PatternIndex): Promise<DependencyGraph> {
    let kept: DependencyGraph;
    try {
        kept = await fs.readJson(localStatePath(cwd, 'dependency-graph.json')) as DependencyGraph;
    } catch {
        return buildDependencyGraph(cwd, index);
    }
    const nodes = new Set(kept.nodes);
    const again = index.files.filter(f => !nodes.has(f.path) || f.indexedAt > kept.generatedAt).map(f => f.path);
    return again.length || nodes.size !== index.files.length ? updateDependencyGraph(cwd, index, kept, again) : kept;
}

export async function updateDependencyGraph(
    cwd: string,
    index: PatternIndex,
    existing: DependencyGraph,
    changedFiles: string[],
): Promise<DependencyGraph> {
    const files = new Set(index.files.map(file => file.path.split(path.sep).join('/')));
    const root = path.resolve(cwd);
    const changed = new Set(changedFiles.flatMap(file => {
        const relative = path.relative(root, path.resolve(root, file));
        if (!relative || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return [];
        return [relative.split(path.sep).join('/')];
    }));
    const edges = existing.edges.filter(edge => !changed.has(edge.from) && files.has(edge.from) && files.has(edge.to));
    for (const from of changed) {
        if (!files.has(from)) continue;
        try {
            const content = await fs.readFile(path.join(cwd, from), 'utf8');
            for (const specifier of importsFrom(content)) {
                const to = resolveImport(from, specifier, files);
                if (to) edges.push({ from, to });
            }
        } catch {
            // Deleted files are removed from the node and edge sets.
        }
    }
    const graph: DependencyGraph = { version: 1, generatedAt: new Date().toISOString(), nodes: [...files], edges };
    writeWhole(localStatePath(cwd, 'dependency-graph.json'), JSON.stringify(graph));
    return graph;
}

export function affectedDependents<T extends Pick<DependencyGraph, 'edges'>>(graph: T, changedFiles: string[]): string[] {
    const affected = new Set(changedFiles);
    let changed = true;
    while (changed) {
        changed = false;
        for (const edge of graph.edges) {
            if (affected.has(edge.to) && !affected.has(edge.from)) {
                affected.add(edge.from);
                changed = true;
            }
        }
    }
    return [...affected];
}
