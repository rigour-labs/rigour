/**
 * The import graph one run follows, both ways (who imports a file, what it imports), and which files may hold a write.
 * Built once per run from the repository's files or git's graph; following it afterwards is map and set lookups only.
 * Where the graph does not say which files may hold a write (no git graph), a file's text is tested instead.
 */
import path from 'path';
import { fileText } from './file-cache.js';
import { CANDIDATE, SKIPPED } from './files.js';
import { pathKey } from './path-key.js';
import type { Resolver } from './resolver.js';

export class ImportIndex {
    private readonly reverse = new Map<string, string[]>();
    private readonly forward = new Map<string, string[]>();

    /** `edges`: each importing file (absolute) and the specifier it names; `writes`: the files that may hold a write, when known. */
    private readonly writes?: Set<string>;

    constructor(edges: Iterable<[string, string]>, resolver: Resolver | undefined, writes?: Set<string>) {
        for (const [file, specifier] of edges) {
            const target = resolver?.resolve(file, specifier);
            if (!target) continue;
            push(this.reverse, pathKey(target), pathKey(file));
            push(this.forward, pathKey(file), pathKey(target));
        }
        this.writes = writes && new Set([...writes].map(file => pathKey(file)));
    }

    /** The files that import this one. */
    importersOf(file: string): string[] {
        return this.reverse.get(pathKey(file)) ?? [];
    }

    /** The files this one imports, when the graph has it read; undefined otherwise. */
    calleesOf(file: string): string[] | undefined {
        return this.forward.get(pathKey(file));
    }

    /** The file may hold a write the check reads (an over-approximation: it is not parsed); never a test or build output. */
    holdsWrite(file: string): boolean {
        return this.writes ? !skipped(file) && this.writes.has(pathKey(file)) : textHoldsWrite(file);
    }
}

/** The file's text may hold a write (the prefilter); never a test or build output. */
export function textHoldsWrite(file: string): boolean {
    return !skipped(file) && CANDIDATE.test(fileText(file) ?? '');
}

function skipped(file: string): boolean {
    return SKIPPED.test(file.split(path.sep).join('/'));
}

function push(map: Map<string, string[]>, key: string, value: string): void {
    const list = map.get(key);
    if (list) list.push(value);
    else map.set(key, [value]);
}
