/**
 * What the team approved for this repository (a memory a person shared, a lesson a person promoted), as this machine
 * last received it from the team database or holds it itself: read in a few milliseconds, with no network, so a
 * briefing gives it without the agent asking. Another repository's stays out: `rigour_recall` still finds it.
 */
import { readRows } from './db.js';
import { sameRepositoryIds } from './repository-origin.js';

export interface ApprovedNote {
    id: string;
    /** The memory's key, when it was a saved note. */
    key: string;
    value: string;
    /** When it was approved or last changed, in ISO form. */
    timestamp: string;
    /** Approved for the team; otherwise by a person on this machine. */
    team: boolean;
}

/** The most read: newest first, so an old store cannot slow a briefing. */
const MOST = 300;

export function approvedNotes(cwd: string): ApprovedNote[] {
    const ids = sameRepositoryIds(cwd);
    const rows = readRows(
        `SELECT id, kind, subject, visibility, updated_at FROM lessons
         WHERE state = 'promoted' AND kind != 'interaction' AND repository_id IN (${ids.map(() => '?').join(', ')})
         ORDER BY updated_at DESC LIMIT ${MOST}`,
        ...ids,
    );
    return rows.map(row => {
        const subject = String(row.subject);
        // A memory's subject is `<key>: <value>` (shareMemoryLesson).
        const split = row.kind === 'memory' ? subject.indexOf(': ') : -1;
        return {
            id: String(row.id),
            key: split > 0 ? subject.slice(0, split) : '',
            value: split > 0 ? subject.slice(split + 2) : subject,
            timestamp: new Date(Number(row.updated_at)).toISOString(),
            team: row.visibility === 'team',
        };
    });
}
