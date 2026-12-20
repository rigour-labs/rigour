import { GoldenRecord } from '../services/context-engine.js';
import { Failure, Severity, Provenance } from '../types/index.js';
import type { FileSystemCache } from '../services/filesystem-cache.js';
import type { UnjudgedWrite } from './write-contract/unjudged.js';

export interface GateContext {
    cwd: string;
    record?: GoldenRecord;
    ignore?: string[];
    patterns?: string[];
    /** Shared file cache across gates — reduces memory ~80% on large repos */
    fileCache?: FileSystemCache;
    /** A gate that could not check (nothing to compare with) says why: the run shows SKIP, never PASS. */
    skip?: (reason: string) => void;
    /** An independent review reads what the pull request could steer (a tsconfig) at this commit, the base. */
    trustedRef?: string;
    /**
     * The base a review compares this checkout's rigour.yml with under RIGOUR_OFFLINE=1 (review/config-at-base.ts):
     * `ref` unset when the run asked for a base and could not find one. Absent when it asked for none.
     */
    configBase?: { ref?: string };
    /**
     * An independent or CI review: what the checkout holds is the change's own (a committed node_modules, …), so a gate
     * reads only inside the repository and fails closed on what it may not read (the write contract).
     */
    untrusted?: boolean;
    /** What a gate saw and could not judge (the write contract's writes): reported beside its findings, never deciding its status. */
    unjudged?: (writes: UnjudgedWrite[]) => void;
    /** A gate with nothing to judge against (the write contract with no migrations): it did not apply, which is not a pass. */
    inapplicable?: (reason: string) => void;
}

export abstract class Gate {
    constructor(public readonly id: string, public readonly title: string) { }

    abstract run(context: GateContext): Promise<Failure[]>;

    /**
     * A gate whose findings are notes until the team opts in to blocking: `rigour check` reports them, its summary says
     * NOTE for the gate, and its verdict ignores them, as the review's does (they are `likely`).
     */
    get advisory(): boolean { return false; }

    /**
     * A gate whose every finding decides `rigour check`, whatever its severity: one that stops an agent rather than
     * judging code (the retry loop breaker). Every other gate's findings decide by the review's rule (quiet.ts mustFix).
     */
    get decisive(): boolean { return false; }

    /** Default provenance for this gate — subclasses override */
    protected get provenance(): Provenance { return 'traditional'; }

    protected createFailure(details: string, files?: string[], hint?: string, title?: string, line?: number, endLine?: number, severity?: Severity): Failure {
        return {
            id: this.id,
            title: title || this.title,
            details,
            severity: severity || 'medium',
            provenance: this.provenance,
            files,
            line,
            endLine,
            hint,
        };
    }
}
