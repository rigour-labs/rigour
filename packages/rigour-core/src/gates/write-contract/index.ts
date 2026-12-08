/**
 * Write contract: an insert or upsert the repository's own migrations say the
 * database will reject (findings.ts says which, and when it stays silent).
 *
 * On by default and never blocking: each finding is `likely`, a note in review
 * and a warning at the edit, until the team sets `block: true`, which makes it
 * `proven`. It runs on the files a change touches and reads the migrations it
 * needs, and only speaks when it can read both the write and the table fully.
 * Every write it saw and could not judge is reported as such (unjudged.ts).
 */
import path from 'path';
import { Gate, type GateContext } from '../base.js';
import type { Failure } from '../../types/index.js';
import { FileScanner } from '../../utils/scanner.js';
import { loadDatabases } from './databases.js';
import { downstreamJudgement } from './downstream.js';
import { judgeWrite, type Database } from './findings.js';
import { CANDIDATE, SKIPPED, SOURCE } from './files.js';
import { Sources } from './sources.js';
import type { UnjudgedWrite } from './unjudged.js';
import { fileText } from './file-cache.js';
import { findWrites } from './writes.js';

export interface WriteContractConfig {
    enabled?: boolean;
    /** Globs for migration .sql files; each directory is replayed as its own database. */
    migrations?: string[];
    /** Opt in: the findings block. By default they are notes. */
    block?: boolean;
}

export interface WriteFinding {
    file: string;
    line: number;
    lines: number[];
    message: string;
    hint: string;
    /** A finding about writes the change feeds elsewhere: its message before they are named, and each one it reaches. */
    base?: string;
    writes?: string[];
}

/**
 * Writes judged: what the database will reject, and the writes that could not be judged. With no migrations at all
 * the check does not apply: `noMigrations`, and `unjudged` lists the writes it saw, which callers do not report as such.
 */
export interface WriteJudgement { findings: WriteFinding[]; unjudged: UnjudgedWrite[]; noMigrations?: boolean }

export const NO_MIGRATIONS = 'no migrations found';
const SKIP = ['**/node_modules/**', '**/dist/**', '**/build/**', '**/*.test.*', '**/*.spec.*', '**/__tests__/**', '**/*.d.ts', '**/migrations/**', '**/seeds/**'];

export class WriteContractGate extends Gate {
    constructor(private config: WriteContractConfig = {}) {
        super('write-contract', 'Write the database will reject');
    }

    override get advisory(): boolean {
        return !this.config.block;
    }

    async run(context: GateContext): Promise<Failure[]> {
        if (this.config.enabled === false) return [];
        const files = await this.sourceFiles(context, context.patterns);
        const databases = lazyDatabases(context.cwd, this.config.migrations ?? [], context.ignore ?? []);
        // A change's writes can be fed from files it did not touch: the repository's files, listed once, give the imports.
        const scoped = !!context.patterns && files.length > 0 && (await databases()).length > 0;
        const sources = new Sources(context.cwd, { changed: files, repo: scoped ? await this.sourceFiles(context, undefined) : files });
        const judged: WriteJudgement[] = [];
        for (const file of files) {
            // Read through the process-wide cache the flow shares: a file is read again only when it changes.
            const content = fileText(path.join(context.cwd, file));
            if (content !== undefined) judged.push(await writeContractFindings(file, content, databases, sources));
        }
        if (scoped) judged.push(downstreamJudgement(files, sources, await databases()));
        this.report(judged, context);
        return judged.flatMap(result => result.findings.map(finding => this.failure(finding)));
    }

    private async sourceFiles(context: GateContext, patterns: string[] | undefined): Promise<string[]> {
        const found = await FileScanner.findFiles({ cwd: context.cwd, patterns, ignore: [...(context.ignore ?? []), ...SKIP] });
        return found.filter(file => SOURCE.test(file));
    }

    /** Writes it could not judge; or, with no migrations to judge them against, that the check does not apply. */
    private report(judged: WriteJudgement[], context: GateContext): void {
        if (judged.some(result => result.noMigrations && result.unjudged.length > 0)) {
            context.inapplicable?.(NO_MIGRATIONS);
            return;
        }
        const unjudged = judged.flatMap(result => result.unjudged);
        if (unjudged.length > 0) context.unjudged?.(unjudged);
    }

    private failure(finding: WriteFinding): Failure {
        return {
            ...this.createFailure(finding.message, [finding.file], finding.hint, undefined, finding.line, undefined, 'high'),
            lines: finding.lines,
            certainty: this.config.block ? 'proven' : 'likely',
        };
    }
}

/** The databases the migrations build, read once and only when a file has a write to judge. */
export function lazyDatabases(cwd: string, globs: string[], ignore: string[]): () => Promise<Database[]> {
    let loaded: Promise<Database[]> | undefined;
    return () => {
        loaded ??= loadDatabases(cwd, globs, ignore).catch(unreadableMigrations);
        return loaded;
    };
}

/** File errors reading migrations (I/O, not code) a run cannot fix. */
const UNREADABLE = new Set(['ENOENT', 'EACCES', 'EPERM', 'EISDIR', 'ENOTDIR', 'ELOOP', 'EMFILE', 'ENFILE', 'EIO']);

/**
 * Migrations that cannot be read leave nothing to judge against: the check stays silent rather than fail the run.
 * Anything else is a fault in the check and surfaces.
 */
function unreadableMigrations(error: unknown): Database[] {
    if (UNREADABLE.has((error as NodeJS.ErrnoException | undefined)?.code ?? '')) return [];
    throw error;
}

/** What the database will reject among one file's writes, and which of them could not be judged. */
export async function writeContractFindings(file: string, content: string, databases: () => Promise<Database[]>, sources = new Sources()): Promise<WriteJudgement> {
    if (!SOURCE.test(file) || SKIPPED.test(file.replace(/\\/g, '/')) || !CANDIDATE.test(content)) return { findings: [], unjudged: [] };
    const writes = findWrites(file, content, sources);
    if (writes.length === 0) return { findings: [], unjudged: [] };
    const loaded = await databases();
    const findings: WriteFinding[] = [];
    const unjudged: UnjudgedWrite[] = [];
    for (const write of writes) {
        const judged = judgeWrite(write, loaded);
        findings.push(...judged.issues.map(issue => ({ file, line: write.line, lines: write.lines, message: issue.message, hint: issue.hint })));
        if (judged.unjudged) unjudged.push({ file, line: write.line, lines: write.lines, reason: judged.unjudged });
    }
    return { findings, unjudged, ...(loaded.length === 0 ? { noMigrations: true } : {}) };
}
