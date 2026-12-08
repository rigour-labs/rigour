/**
 * The databases the migrations build, replayed once per process for as long as their files are unchanged: an edit
 * hook or a long-lived server (MCP, Studio) checks file after file against the same migrations. A set is keyed by each
 * of its files' path, size and modification time, so any change to one replays that set again.
 */
import fs from 'fs-extra';
import path from 'path';
import { migrationGroups } from '../unindexed-reads/migrations.js';
import { replayMigrations } from '../unindexed-reads/schema.js';
import { Refused, refuses, touchedBy, unread } from './confined.js';
import { replayContracts } from './contracts.js';
import type { Database } from './findings.js';

/** Enough for every migrations folder of a few repositories; the oldest set is dropped past it. */
const MAX_SETS = 32;
const replayed = new Map<string, Database>();

/** A migration a run does not read (past the size cap, or not a regular file): the check does not apply, and says which. */
export class MigrationNotRead extends Error {}

/**
 * How migrations are read: `untrusted` (an independent or CI review, confined.ts), the files the change touched
 * (`touched`, its scope) and the base it is compared with, when there is one to trust (`base`).
 */
export interface Reading { untrusted?: boolean; touched?: ReadonlySet<string>; base?: string }

/**
 * The databases, and the migrations left out: past the cap and untouched by the change, each said with why. Any other
 * migration not read leaves the check inapplicable locally (MigrationNotRead), and is refused in an untrusted review.
 */
export async function loadDatabases(cwd: string, globs: string[], ignore: string[], reading: Reading = {}): Promise<{ databases: Database[]; skipped: { file: string; reason: string }[] }> {
    const skipped: { file: string; reason: string }[] = [];
    const groups = (await migrationGroups(cwd, globs, ignore)).map(group => group.filter(file => {
        const found = unread(cwd, file, !!reading.untrusted);
        if (!found) return true;
        const touched = found.large && touchedBy(cwd, file, reading.touched ?? new Set(), reading.base);
        if (found.large && !touched) return !skipped.push({ file, reason: found.reason });
        throw reading.untrusted && refuses(found, touched) ? new Refused(found.reason) : new MigrationNotRead(found.reason);
    })).filter(group => group.length > 0);
    return { databases: await Promise.all(groups.map(group => databaseOf(group.map(file => path.join(cwd, file))))), skipped };
}

async function databaseOf(files: string[]): Promise<Database> {
    const stats = await Promise.all(files.map(file => fs.stat(file)));
    const key = files.map((file, i) => `${file}\u0000${stats[i].size}\u0000${stats[i].mtimeMs}`).join('\u0001');
    const cached = replayed.get(key);
    if (cached) return cached;
    const sql = await Promise.all(files.map(file => fs.readFile(file, 'utf-8')));
    const database = { contracts: replayContracts(sql), indexes: replayMigrations(sql) };
    replayed.set(key, database);
    if (replayed.size > MAX_SETS) replayed.delete(replayed.keys().next().value!);
    return database;
}
