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
import { refuseUnconfined, Refused, unread } from './confined.js';
import { loadDatabases, MigrationNotRead, type Reading } from './databases.js';
import { downstreamJudgement } from './downstream.js';
import { judgeWrite, type Database } from './findings.js';
import { CANDIDATE, SKIPPED, SOURCE } from './files.js';
import { Sources } from './sources.js';
import { boundNote, type UnjudgedWrite } from './unjudged.js';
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
 * Writes judged: what the database will reject, and the writes that could not be judged. With no migrations to judge
 * against the check does not apply: `inapplicable` says why, and `unjudged` lists the writes it saw (where it applied).
 */
export interface WriteJudgement {
    findings: WriteFinding[];
    unjudged: UnjudgedWrite[];
    inapplicable?: string;
    /** The check itself failed (the edit hook says so in one line rather than lose its other gates). */
    failed?: string;
    /**
     * What stopped it looking further where no write it could count was left unjudged (importers not searched), with
     * the lines it applies to: said once, never counted as a write.
     */
    remarks?: { file: string; text: string; lines: number[] }[];
}

const NO_MIGRATIONS = 'no migrations found';
const MIGRATIONS_UNREADABLE = 'migrations could not be read';

/**
 * The databases to judge against, read on first call; `inapplicable` says why there are none, once read, and `skipped`
 * the migrations left out (past the size cap, untouched by the change).
 */
export interface Databases { (): Promise<Database[]>; inapplicable?: string; skipped?: { file: string; reason: string }[] }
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
        // An untrusted review refuses a changed source it may not read: the gate errors rather than judge less.
        refuseUnconfined(context.cwd, files, !!context.untrusted, !!context.patterns);
        const reading: Reading = { untrusted: !!context.untrusted, touched: new Set(context.patterns ?? []), ...(context.trustedRef ? { base: context.trustedRef } : {}) };
        const databases = lazyDatabases(context.cwd, this.config.migrations ?? [], context.ignore ?? [], reading);
        // A change's writes can be fed from files it did not touch: the repository's files, listed once, give the imports.
        const scoped = !!context.patterns && files.length > 0 && (await databases()).length > 0;
        const sources = new Sources(context.cwd, { changed: files, repo: scoped ? await this.sourceFiles(context, undefined) : files });
        const judged: WriteJudgement[] = [notRead(context.cwd, files)];
        for (const file of files) {
            // Read through the process-wide cache the flow shares: a file is read again only when it changes.
            const content = fileText(path.join(context.cwd, file));
            if (content !== undefined) judged.push(await writeContractFindings(file, content, databases, sources));
        }
        if (scoped) judged.push(downstreamJudgement(files, sources, await databases()));
        judged.push(skippedMigrations(databases));
        this.report(judged, context);
        return judged.flatMap(result => result.findings.map(finding => this.failure(finding)));
    }

    private async sourceFiles(context: GateContext, patterns: string[] | undefined): Promise<string[]> {
        const found = await FileScanner.findFiles({ cwd: context.cwd, patterns, ignore: [...(context.ignore ?? []), ...SKIP] });
        return found.filter(file => SOURCE.test(file));
    }

    /**
     * Writes it could not judge; or, with no migrations to judge them against, that the check does not apply, beside the
     * writes it saw, so a review says so only when the change touched one of them.
     */
    private report(judged: WriteJudgement[], context: GateContext): void {
        // A stop that left no write to count (importers not searched) is still said, on the lines it applies to: here as a limit.
        const remarks = judged.flatMap(result => result.remarks ?? []).map((remark): UnjudgedWrite => ({ file: remark.file, line: remark.lines[0] ?? 1, lines: remark.lines, reason: 'limit', note: remark.text }));
        const unjudged = [...judged.flatMap(result => result.unjudged), ...remarks];
        if (unjudged.length === 0) return;
        const inapplicable = judged.find(result => result.inapplicable && result.unjudged.length > 0)?.inapplicable;
        if (inapplicable) context.inapplicable?.(inapplicable);
        context.unjudged?.(unjudged);
    }

    private failure(finding: WriteFinding): Failure {
        return {
            ...this.createFailure(finding.message, [finding.file], finding.hint, undefined, finding.line, undefined, 'high'),
            lines: finding.lines,
            certainty: this.config.block ? 'proven' : 'likely',
        };
    }
}

/** Changed sources past the size cap, not read: each a write not judged, said on its first line. */
function notRead(cwd: string, files: string[]): WriteJudgement {
    const unjudged = files.flatMap((file): UnjudgedWrite[] => {
        const found = unread(cwd, file, false);
        return found ? [{ file, line: 1, lines: [1], reason: 'limit', note: `not read: ${found.reason}` }] : [];
    });
    return { findings: [], unjudged };
}

/** Migrations left out (past the cap, untouched by the change): said on the migration, as a limit. */
function skippedMigrations(databases: Databases): WriteJudgement {
    const unjudged = (databases.skipped ?? []).map((skip): UnjudgedWrite => ({ file: skip.file, line: 1, lines: [1], reason: 'limit', note: `migration not read: ${skip.reason} (the others were)` }));
    return { findings: [], unjudged };
}

/**
 * The databases the migrations build, read once and only when a file has a write to judge. Migrations it cannot read
 * leave the check inapplicable, saying so; in an untrusted review they fail the check instead.
 */
export function lazyDatabases(cwd: string, globs: string[], ignore: string[], reading: Reading = {}): Databases {
    let loaded: Promise<Database[]> | undefined;
    const databases: Databases = () => {
        loaded ??= loadDatabases(cwd, globs, ignore, reading).then(read => {
            if (read.skipped.length) databases.skipped = read.skipped;
            return read.databases;
        }).catch(error => {
            if (error instanceof Refused || reading.untrusted) throw error;
            const none = error instanceof MigrationNotRead ? [] : unreadableMigrations(error);
            databases.inapplicable = error instanceof MigrationNotRead ? `${MIGRATIONS_UNREADABLE}: ${error.message}` : MIGRATIONS_UNREADABLE;
            return none;
        });
        return loaded;
    };
    return databases;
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
export async function writeContractFindings(file: string, content: string, databases: Databases, sources = new Sources()): Promise<WriteJudgement> {
    if (!SOURCE.test(file) || SKIPPED.test(file.replace(/\\/g, '/')) || !CANDIDATE.test(content)) return { findings: [], unjudged: [] };
    const writes = findWrites(file, content, sources);
    if (writes.length === 0) return { findings: [], unjudged: [] };
    const loaded = await databases();
    const findings: WriteFinding[] = [];
    const unjudged: UnjudgedWrite[] = [];
    for (const write of writes) {
        const judged = judgeWrite(write, loaded);
        findings.push(...judged.issues.map(issue => ({ file, line: write.line, lines: write.lines, message: issue.message, hint: issue.hint })));
        if (judged.unjudged) unjudged.push({ file, line: write.line, lines: write.lines, reason: judged.unjudged, ...boundNote(judged.unjudged, write.note) });
    }
    return { findings, unjudged, ...(loaded.length === 0 ? { inapplicable: databases.inapplicable ?? NO_MIGRATIONS } : {}) };
}
