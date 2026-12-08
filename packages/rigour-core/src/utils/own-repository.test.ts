/**
 * The guard at the places Rigour keeps something about a repository (profile.ts assertOwnRepository), called directly:
 * for a repository of another profile than the one applied, each drops its write and counts it.
 */
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appendAgentEvent } from '../review/effectiveness.js';
import { recordAgentWrites } from '../review-learning/human-edits.js';
import { recordReviewOutcome } from '../review/agent-fixes.js';
import { recordInteractionEvidence, shareMemoryLesson } from '../storage/lessons.js';
import { recordFixLessons } from '../storage/fix-lessons.js';
import { recordSessionBaseline } from '../hooks/session-state.js';
import { droppedWrites, assertOwnRepository } from './profile.js';
import { openDatabase } from '../storage/db.js';
import { insertScan } from '../storage/scans.js';
import { insertFindings } from '../storage/findings.js';
import { recordScore } from '../services/score-history.js';
import { appendStory } from '../review/stories.js';
import { recordOutcome } from '../review/check-outcomes.js';
import { dismissFinding } from '../review/quiet.js';
import { appendDeepRun } from '../review/deep-runs.js';
import { previewReviewDecisions, syncReviewDecisions } from '../storage/team-review-decisions.js';
import { queueLocalLessonsForTeam } from '../storage/team-import.js';

let root: string;
let theirs: string;
const saved = { ...process.env };

beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'own-repository-')));
    theirs = path.join(root, 'work', 'globex', 'api');
    fs.mkdirSync(theirs, { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: theirs });
    execFileSync('git', ['-c', 'user.email=a@example.com', '-c', 'user.name=a', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: theirs });
    process.env.RIGOUR_PROFILES = path.join(root, 'profiles.json');
    fs.writeFileSync(process.env.RIGOUR_PROFILES, JSON.stringify({ profiles: [{ name: 'acme', match: [path.join(root, 'work', 'acme')] }, { name: 'globex', match: [path.join(root, 'work', 'globex')] }] }));
    // This process applied acme's profile; `theirs` is globex's.
    process.env.RIGOUR_PROFILE = 'acme';
    process.env.RIGOUR_PROFILE_SET = '';
});
afterEach(() => {
    process.env = { ...saved };
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe("the places Rigour keeps something about a repository, for another profile's", () => {
    it('drop the write and count it', async () => {
        const before = droppedWrites();
        appendAgentEvent(theirs, { type: 'hook_check' } as never);
        recordAgentWrites(theirs, ['src/a.ts']);
        recordSessionBaseline(theirs, 'session-1');
        expect(recordReviewOutcome(theirs, [], ['src/a.ts'], 'edit').opened).toBe(0);
        expect(await recordInteractionEvidence(theirs, { tool: 'x', outcome: 'success', phase: 'request', requestId: 'r' } as never)).toBeNull();
        expect(await shareMemoryLesson(theirs, 'k', 'v')).toBeNull();
        expect(await recordFixLessons(theirs, [{ rule: 'r', title: 't' } as never])).toEqual([]);
        expect(fs.existsSync(path.join(theirs, '.rigour'))).toBe(false);
        expect(droppedWrites() - before).toBeGreaterThanOrEqual(7);
    });

    it('drop scans, findings, score history, stories, outcomes, dismissals and deep runs inside the storage functions', async () => {
        const before = droppedWrites();
        const db = await openDatabase();
        expect(db).not.toBeNull();
        const report = { status: 'FAIL', stats: { duration_ms: 1, score: 50 }, failures: [{ id: 'x', title: 't', details: 'd', severity: 'high', files: ['a.ts'] }] } as never;
        expect(await insertScan(db!, theirs, 'globex/api', report)).toBeUndefined();
        await insertFindings(db!, theirs, 'scan-1', [{ id: 'x', title: 't', details: 'd', severity: 'high', files: ['a.ts'] }] as never);
        expect((await db!.all("SELECT * FROM scans WHERE repo = 'globex/api'")).length).toBe(0);
        expect((await db!.all("SELECT * FROM findings WHERE scan_id = 'scan-1'")).length).toBe(0);
        await db!.close();
        recordScore(theirs, report);
        appendStory(theirs, { at: 'now', stage: 'edit', file: 'a.ts', rule: 'r', title: 't', diff: [] } as never);
        recordOutcome(theirs, 'security-patterns', 'fixed');
        expect(dismissFinding(theirs, '0123456789abcdef', 'not a bug')).toBe(false);
        appendDeepRun(theirs, { enabled: true, status: 'ok' } as never);
        expect(fs.existsSync(path.join(theirs, '.rigour'))).toBe(false);
        expect(droppedWrites() - before).toBeGreaterThanOrEqual(7);
    });

    it("send and receive none of its review decisions, and queue none of its lessons for this profile's team", async () => {
        const scope = { organizationId: 'acme', teamId: 'web', actorId: 'dev-a', databaseUrl: 'postgresql://x@127.0.0.1:9/x' } as never;
        const pool = { query: async () => { throw new Error('the team database must not be asked'); } } as never;
        const input = { cwd: theirs, origin: 'github.com/globex/api', repositoryId: 'id', person: 'dev@example.com', scope } as never;
        expect((await syncReviewDecisions(pool, {} as never, input)).held).toContain("not this run's profile's");
        expect((await previewReviewDecisions({} as never, input)).held).toContain("not this run's profile's");
        Object.assign(process.env, { RIGOUR_PROFILE_SET: 'RIGOUR_HOME', RIGOUR_ORGANIZATION_ID: 'acme', RIGOUR_TEAM_ID: 'web', RIGOUR_ACTOR_ID: 'dev-a', RIGOUR_TEAM_DATABASE_URL: 'postgresql://x@127.0.0.1:9/x' });
        await expect(queueLocalLessonsForTeam([theirs], { dryRun: true })).rejects.toThrow("Not this run's profile's repositories");
    });

    it("answers again once the profiles file changes, as a long-running server needs", () => {
        expect(assertOwnRepository(theirs)).toBe(false);
        fs.writeFileSync(process.env.RIGOUR_PROFILES!, JSON.stringify({ profiles: [{ name: 'acme', match: [path.join(root, 'work')] }] }));
        const later = new Date(Date.now() + 5000);
        fs.utimesSync(process.env.RIGOUR_PROFILES!, later, later);
        expect(assertOwnRepository(theirs)).toBe(true);
    });
});
