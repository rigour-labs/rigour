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
import { droppedWrites } from './profile.js';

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
});
