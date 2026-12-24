import { execFileSync } from 'child_process';
import { createHash } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { decisionRows, personOf, readCompiledChecks, readLessons, type AgentEvent, type LessonRecord, type ReviewLesson, type Story } from '@rigour-labs/core';
import { buildLearning, decideCompiledCheckFromStudio, loadLearning, decideReviewLesson, proposeChecksFromStudio, readableFixLesson } from './studio-learning.js';

const now = new Date('2026-10-09T12:00:00Z');
const lesson: LessonRecord = {
    id: 'l1', repositoryId: 'r', visibility: 'team' as any, state: 'validated' as any, kind: 'fix',
    subject: 'Fixed before: Credential header follows redirects (semantic-bugs). The cookie reaches fetch.',
    evidence: { files: ['src/a.ts', 'src/b.ts'] }, confidence: 1, source: 'fix', createdAt: Date.parse('2026-09-20T00:00:00Z'), updatedAt: 0,
};
const story = (at: string, stage: Story['stage'] = 'edit'): Story => ({ id: at, at, stage, file: 'src/c.ts', rule: 'semantic-bugs', title: 'Credential header follows redirects', diff: [] });

describe('buildLearning', () => {
    it("follows a lesson from where it was learned to the repeats it stopped", () => {
        const events: AgentEvent[] = [
            { type: 'lessons_served', timestamp: '2026-10-01T00:00:00Z', via: 'recall', lessons: [lesson.subject] },
            { type: 'lessons_served', timestamp: '2026-10-02T00:00:00Z', via: 'review', lessons: [lesson.subject, 'other'] },
        ];
        const learning = buildLearning({ now, lessons: [lesson], reviewLessons: [], stories: [story('2026-09-19T00:00:00Z', 'stop'), story('2026-10-05T00:00:00Z')], events });
        expect(learning.lessons[0]).toMatchObject({
            text: 'Credential header follows redirects: The cookie reaches fetch.',
            origin: 'development', learnedFrom: '2 fixes as an agent tried to finish', scope: 'team',
            told: 2, stoppedInDevelopment: 1, reachedPr: null,
        });
        expect(learning.prRecorded).toBe(false);
        expect(learning.weeks.map(w => [w.stoppedInDevelopment, w.reachedPr])).toEqual([[0, null], [0, null], [0, null], [1, null]]);
    });

    it('counts repeats that reached a PR once branch reviews are recorded here', () => {
        const events: AgentEvent[] = [{ type: 'pr_catches', timestamp: '2026-10-08T00:00:00Z', findings: [{ rule: 'semantic-bugs', title: 'Credential header follows redirects', file: 'src/d.ts' }] }];
        const learning = buildLearning({ now, lessons: [lesson], reviewLessons: [], stories: [], events });
        expect(learning.lessons[0].reachedPr).toBe(1);
        expect(learning.weeks[3].reachedPr).toBe(1);
    });

    it('does not repeat the title when the detail says the same thing', () => {
        const same = { ...lesson, subject: 'Fixed before: Stripe API key detected in code (security-patterns). Stripe API key detected in code.' };
        expect(buildLearning({ now, lessons: [same], reviewLessons: [], stories: [], events: [] }).lessons[0].text).toBe('Stripe API key detected in code');
    });

    it('shows a lesson once, in words, without a truncated title or rule tag', () => {
        expect(readableFixLesson("Fixed before: [credential-redirect] The `x-hook-signature` header is sent through `fetch(endpoint, { method: 'POST', headers: { 'x-h…` (semantic-bugs). [credential-redirect] The `x-hook-signature` header is sent through `fetch(endpoint, { method: 'POST', headers: { 'x-hook-signature': signature } })` without `redirect: \"manual\"`."))
            .toBe("The `x-hook-signature` header is sent through `fetch(endpoint, { method: 'POST', headers: { 'x-hook-signature': signature } })` without `redirect: \"manual\"`");
        const twice = [lesson, { ...lesson, id: 'l2', visibility: 'personal' as any }];
        expect(buildLearning({ now, lessons: twice, reviewLessons: [], stories: [], events: [] }).lessons).toHaveLength(1);
    });
});

describe("team memory candidates, as an sme sees them", () => {
    const memory = (id: string, actorId: string, value: string, over: Partial<LessonRecord> = {}): LessonRecord => ({
        ...lesson, id, actorId, kind: 'memory', state: 'candidate' as any, visibility: 'team' as any, subject: `retries: ${value}`,
        evidence: { key: 'retries', value }, source: 'rigour_remember', ...over,
    });
    const build = (lessons: LessonRecord[]) => buildLearning({ now, lessons, reviewLessons: [], stories: [], events: [] }).lessons;

    it('names who proposed each, with its key and value, and keeps two proposals of the same value', () => {
        expect(build([memory('a', 'dev-a', 'Use withRetry.'), memory('b', 'reviewer-s', 'Use withRetry.')]).map(l => [l.id, l.proposedBy, l.memory])).toEqual([
            ['a', 'dev-a', { key: 'retries', value: 'Use withRetry.' }],
            ['b', 'reviewer-s', { key: 'retries', value: 'Use withRetry.' }],
        ]);
    });

    it('shows the published copy, not the candidate it was shared from', () => {
        const listed = build([memory('a', 'dev-a', 'x'), memory('p', 'dev-a', 'x', { state: 'promoted' as any, source: 'published:a' })]);
        expect(listed.map(l => [l.id, l.state, l.proposedBy])).toEqual([['p', 'promoted', undefined]]);
    });

    it("offers Share and Take back to an sme or owner only, Drop on a teammate's candidate only where they decide, and Drop on your own", async () => {
        const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'learning-team-'));
        const home = fs.mkdtempSync(path.join(os.tmpdir(), 'learning-team-home-'));
        const saved = { ...process.env };
        try {
            Object.assign(process.env, { RIGOUR_HOME: home });
            const { shareMemoryLesson } = await import('@rigour-labs/core');
            process.env.RIGOUR_ACTOR_ID = 'dev-a';
            await shareMemoryLesson(repo, 'retries', 'Use withRetry.');
            process.env.RIGOUR_ACTOR_ID = 'reviewer-s';
            await shareMemoryLesson(repo, 'retries', 'Use withRetry.');
            const decide = async (viewer: { actorId?: string; decidesTeammates?: boolean; role?: 'member' | 'sme' | 'owner' }) => (await loadLearning(repo, now, 4, viewer)).lessons
                .filter(l => l.memory).map(l => [l.proposedBy, l.yours ?? false, l.canDecide, l.noShare ?? null]).sort();
            expect(await decide({ actorId: 'reviewer-s', decidesTeammates: true, role: 'sme' })).toEqual([['dev-a', false, true, null], ['reviewer-s', true, true, null]]);
            const member = 'An sme or owner shares it with the team.';
            expect(await decide({ actorId: 'reviewer-s', decidesTeammates: false, role: 'member' })).toEqual([['dev-a', false, false, member], ['reviewer-s', true, true, member]]);
            // No sync has read the role yet: nothing is offered that the team database may refuse.
            const unknown = 'Your team role is read at the first team sync (rigour team sync): sharing waits for it.';
            expect(await decide({ actorId: 'reviewer-s' })).toEqual([['dev-a', false, false, unknown], ['reviewer-s', true, true, unknown]]);
            // A shared team memory: an sme or owner may take it back.
            const { openDatabase } = await import('@rigour-labs/core');
            const db = (await openDatabase())!;
            await db.run("UPDATE lessons SET state = 'promoted' WHERE actor_id = 'dev-a'");
            await db.close();
            const retire = async (viewer: { actorId?: string; role?: 'member' | 'sme' | 'owner' }) => (await loadLearning(repo, now, 4, viewer)).lessons
                .filter(l => l.state === 'promoted').map(l => l.canRetire ?? false);
            expect(await retire({ actorId: 'reviewer-s', role: 'sme' })).toEqual([true]);
            expect(await retire({ actorId: 'reviewer-s' })).toEqual([false]);
            expect(await retire({ actorId: 'reviewer-s', role: 'member' })).toEqual([false]);
        } finally {
            process.env = saved;
            fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
            fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        }
    });
});

describe('a review lesson evidence took back', () => {
    const takenBack = (extra: ReviewLesson['evidence'] = []): ReviewLesson => ({
        id: 'a1b2c3d4e5f6', text: 'take the lock before the first read', file: 'src/job.ts', symbols: [], state: extra.some(e => e.kind === 'accepted') ? 'verified' : 'candidate', createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z',
        evidence: [
            { kind: 'point', pr: 1, comment: 'c1', author: 'r1' },
            { kind: 'against', pr: 50, comment: 'against-50', author: '', at: '2026-09-10T00:00:00Z' },
            { kind: 'against', pr: 51, comment: 'against-51', author: '', at: '2026-09-20T00:00:00Z' },
            { kind: 'demoted', pr: 51, comment: 'demoted-50-51', author: '', detail: 'taken back: #50, #51 repeated it and settled clean', at: '2026-10-01T00:00:00Z' },
            ...extra,
        ],
    });

    it('shows why and which pull requests, and lets a person promote it again', () => {
        const [journey] = buildLearning({ now, lessons: [], reviewLessons: [takenBack()], stories: [], events: [] }).lessons;
        expect(journey.learnedFrom).toBe('At PR #1, from r1'); // the review point, not the pull requests that took it back
        expect(journey).toMatchObject({ canDecide: true, takenBack: { detail: 'taken back: #50, #51 repeated it and settled clean', prs: [50, 51], at: '2026-10-01T00:00:00Z' } });
    });

    it('no longer shows it as taken back once a person promoted it again', () => {
        const [journey] = buildLearning({ now, lessons: [], reviewLessons: [takenBack([{ kind: 'accepted', pr: 1, comment: 'accepted-x', author: 'lead@team' }])], stories: [], events: [] }).lessons;
        expect(journey.takenBack).toBeUndefined();
        expect(journey.canDecide).toBe(false);
    });

    it('asks about a finding overruled in a pull request thread, and a lesson people keep overruling', () => {
        const overruled = (pr: number) => ({ kind: 'overruled' as const, pr, comment: `reply-${pr}`, author: 'dev-a', source: 'person' as const, detail: 'the job runs alone' });
        const base = { file: 'src/job.ts', symbols: [], createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z' };
        const { lessons } = buildLearning({ now, lessons: [], stories: [], events: [], reviewLessons: [
            { ...base, id: 'f1b2c3d4e5f6', text: 'Two jobs can both write.', finding: '0123456789abcdef', state: 'candidate', evidence: [{ kind: 'point', pr: 7, comment: 'finding-1', author: 'github-actions[bot]', source: 'bot' }, overruled(7)] },
            { ...base, id: 'e1b2c3d4e5f6', text: 'Take the lock first.', state: 'verified', evidence: [{ kind: 'accepted', pr: 1, comment: 'a', author: 'lead@team' }, overruled(8), overruled(9)] },
        ] });
        expect(lessons.map(l => [l.id, l.canDecide, l.overruled])).toEqual([
            ['f1b2c3d4e5f6', true, { by: 'dev-a', detail: 'the job runs alone', pr: 7, approved: false, isLesson: false }],
            ['e1b2c3d4e5f6', true, { by: 'dev-a', detail: 'the job runs alone', pr: 9, approved: false, isLesson: true }],
        ]);
        expect(lessons[0].fromBots).toBeUndefined();
    });

    it('records a decision from Studio with the person\'s git email, final, and refuses what is not a lesson or a decision', () => {
        const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-decide-'));
        try {
            execFileSync('git', ['-C', repo, 'init', '-q']);
            execFileSync('git', ['-C', repo, 'config', 'user.email', 'lead@team.example']);
            fs.mkdirSync(path.join(repo, '.rigour'));
            fs.writeFileSync(path.join(repo, '.rigour', 'review-lessons.json'), JSON.stringify({ version: 1, lessons: [takenBack()] }));
            expect(decideReviewLesson(repo, { id: 'a1b2c3d4e5f6', decision: 'accepted' })).toEqual({ id: 'a1b2c3d4e5f6', state: 'verified' });
            const decision = readLessons(repo)[0].evidence.at(-1);
            expect(decision).toMatchObject({ kind: 'accepted', author: 'lead@team.example', detail: 'decided in Studio' });
            expect(() => decideReviewLesson(repo, { id: 'nope', decision: 'accepted' })).toThrow('12 hex characters');
            expect(() => decideReviewLesson(repo, { id: 'a1b2c3d4e5f6', decision: 'validated' })).toThrow('accepted, rejected, dismissed, not-a-rule, took-back, reworded or scope');
            expect(() => decideReviewLesson(repo, { id: 'a1b2c3d4e5f6', decision: 'reworded' })).toThrow('with a suggested wording');
            expect(() => decideReviewLesson(repo, { id: 'ffffffffffff', decision: 'accepted' })).toThrow('no review lesson');
        } finally {
            fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        }
    });
});

describe('a candidate a later fix changed the lines of', () => {
    const suggested = (extra: ReviewLesson['evidence'] = []): ReviewLesson => ({
        id: 'b1b2c3d4e5f6', text: 'keep the composer scrollable', file: 'src/chat.ts', symbols: [], state: extra.some(e => e.kind === 'accepted') ? 'verified' : 'candidate', createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z',
        evidence: [
            { kind: 'point', pr: 4, comment: 'c4', author: 'r1', actedOn: false },
            { kind: 'lines', pr: 4, comment: 'lines-4-abc', author: '', detail: 'fixed later by abc123def "fix: composer overflow"', at: '2026-09-05T00:00:00Z' },
            ...extra,
        ],
    });

    it('shows the fix for a person to promote or dismiss, and nothing once they have', () => {
        const view = (l: ReviewLesson) => buildLearning({ now, lessons: [], reviewLessons: [l], stories: [], events: [] }).lessons[0];
        expect(view(suggested())).toMatchObject({ canDecide: true, suggested: { detail: 'fixed later by abc123def "fix: composer overflow"', pr: 4 } });
        const dismissed = view(suggested([{ kind: 'dismissed', pr: 4, comment: 'dismissed-x', author: 'lead@team' }]));
        expect(dismissed.suggested).toBeUndefined();
        expect(dismissed.state).toBe('candidate');
        expect(view(suggested([{ kind: 'accepted', pr: 4, comment: 'accepted-x', author: 'lead@team' }])).suggested).toBeUndefined();
    });

    it('records a dismissal from Studio and leaves the lesson a candidate', () => {
        const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-dismiss-'));
        try {
            execFileSync('git', ['-C', repo, 'init', '-q']);
            execFileSync('git', ['-C', repo, 'config', 'user.email', 'lead@team.example']);
            fs.mkdirSync(path.join(repo, '.rigour'));
            fs.writeFileSync(path.join(repo, '.rigour', 'review-lessons.json'), JSON.stringify({ version: 1, lessons: [suggested()] }));
            expect(decideReviewLesson(repo, { id: 'b1b2c3d4e5f6', decision: 'dismissed' })).toEqual({ id: 'b1b2c3d4e5f6', state: 'candidate' });
            expect(readLessons(repo)[0].evidence.at(-1)).toMatchObject({ kind: 'dismissed', author: 'lead@team.example' });
        } finally {
            fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        }
    });
});

describe('a lesson back to a candidate when outcomes stopped promoting', () => {
    it('comes first, with why and the evidence that had promoted it, for a person to promote again or dismiss', () => {
        const newer: ReviewLesson = { id: 'c1c2c3d4e5f6', text: 'newer lesson', file: 'src/x.ts', symbols: [], state: 'candidate', createdAt: '2026-10-05T00:00:00Z', updatedAt: '', evidence: [{ kind: 'point', pr: 9, comment: 'c9', author: 'r' }] };
        const back: ReviewLesson = { id: 'd1d2c3d4e5f6', text: 'guard a missing items list', file: 'src/orders.ts', symbols: [], state: 'candidate', createdAt: '2026-09-01T00:00:00Z', updatedAt: '', evidence: [
            { kind: 'point', pr: 7, comment: 'c7', author: 'r' },
            { kind: 'outcome', pr: 7, comment: 'outcome-abc', author: '', detail: 'fixed later by abc123def "fix: total crashes"' },
            { kind: 'reclassified', pr: 7, comment: 'reclassified-d1d2c3d4e5f6', author: '', detail: 'promoted by the exact-line rule, which no longer promotes on its own' },
        ] };
        const lessons = buildLearning({ now, lessons: [], reviewLessons: [newer, back], stories: [], events: [] }).lessons;
        expect(lessons.map(l => l.id)).toEqual(['d1d2c3d4e5f6', 'c1c2c3d4e5f6']);
        expect(lessons[0]).toMatchObject({ canDecide: true, reclassified: { detail: 'promoted by the exact-line rule, which no longer promotes on its own', evidence: ['fixed later by abc123def "fix: total crashes"'] } });
        const decided = buildLearning({ now, lessons: [], reviewLessons: [{ ...back, evidence: [...back.evidence, { kind: 'dismissed', pr: 7, comment: 'dismissed-x', author: 'lead@team' }] }], stories: [], events: [] }).lessons[0];
        expect(decided.reclassified).toBeUndefined();
    });

    it('says when only review bots had promoted it, after an upgrade reads a store they verified', () => {
        const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-bots-'));
        try {
            const bot = (pr: number, author: string) => ({ kind: 'point' as const, pr, comment: `c${pr}`, author, source: 'bot' as const, prAuthor: `author-${pr}` });
            fs.mkdirSync(path.join(repo, '.rigour'));
            fs.writeFileSync(path.join(repo, '.rigour', 'review-lessons.json'), JSON.stringify({ version: 1, lessons: [{ id: 'b1b2c3d4e5f6', text: 'Add more tests.', file: 'src/x.ts', symbols: [], state: 'verified', promotedBy: 'recurrence', createdAt: '', updatedAt: '', evidence: [bot(1, 'rabbit[bot]'), bot(2, 'helper[bot]')] }] }));
            const [lesson] = buildLearning({ now, lessons: [], reviewLessons: readLessons(repo), stories: [], events: [] }).lessons;
            expect(lesson).toMatchObject({ state: 'candidate', canDecide: true, reclassified: { detail: 'only review bots raised it (no person)' } });
            // Its reason waits on a person, so it is not hidden with the other bot points.
            expect(lesson.fromBots).toBeUndefined();
            const quiet = buildLearning({ now, lessons: [], reviewLessons: [{ id: 'q1', text: 'Add docs.', file: 'src/x.ts', symbols: [], state: 'candidate', createdAt: '', updatedAt: '', evidence: [bot(3, 'rabbit[bot]')] }], stories: [], events: [] }).lessons[0];
            expect(quiet.fromBots).toBe(true);
            // A later fix on its lines is evidence for a person to look at, not a person raising it: still from bots.
            const withLines = buildLearning({ now, lessons: [], reviewLessons: [{ id: 'q2', text: 'Add types.', file: 'src/x.ts', symbols: [], state: 'candidate', createdAt: '', updatedAt: '', evidence: [bot(4, 'rabbit[bot]'), { kind: 'lines', pr: 9, comment: 'lines-9-abc', author: '', detail: 'fixed later by abc' }] }], stories: [], events: [] }).lessons[0];
            expect(withLines.fromBots).toBe(true);
        } finally {
            fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        }
    });

    it('proposes compiled checks from Studio, and records a decision with the person\'s git email or refuses without one', () => {
        const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-compiled-'));
        try {
            execFileSync('git', ['-C', repo, 'init', '-q']);
            execFileSync('git', ['-C', repo, 'config', 'user.email', 'lead@team.example']);
            fs.mkdirSync(path.join(repo, '.rigour'));
            fs.writeFileSync(path.join(repo, '.rigour', 'review-lessons.json'), JSON.stringify({ version: 1, lessons: [{ id: 'L1', text: 'Never call `fetchAll` here.', file: 'src/load.ts', symbols: ['fetchAll'], state: 'verified', createdAt: '', updatedAt: '', evidence: [{ kind: 'point', pr: 1, comment: 'p', author: 'r' }, { kind: 'accepted', pr: 1, comment: 'a', author: 'lead@team.example' }] }] }));
            expect(proposeChecksFromStudio(repo)).toEqual({ proposed: 1 });
            expect(decideCompiledCheckFromStudio(repo, { id: 'c-L1', state: 'active' })).toMatchObject({ state: 'active', by: 'lead@team.example' });
            expect(() => decideCompiledCheckFromStudio(repo, { id: 'c-L1', state: 'proposed' })).toThrow('active or withdrawn');
            expect(() => decideCompiledCheckFromStudio(repo, { id: 'c-nope', state: 'withdrawn' })).toThrow('no compiled check');
            execFileSync('git', ['-C', repo, 'config', 'user.email', '']);
            expect(() => decideCompiledCheckFromStudio(repo, { id: 'c-L1', state: 'withdrawn' })).toThrow('no git email');
            expect(readCompiledChecks(repo)[0].state).toBe('active');
        } finally {
            fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        }
    });
});


describe('a corrected wording for a lesson a person decided', () => {
    it('is shown beside the lesson, and taken from Studio only on the person\'s word, recorded', () => {
        const decided: ReviewLesson = {
            id: 'c1b2c3d4e5f6', text: 'This reads every row.', file: 'src/a.ts', symbols: [], state: 'verified', promotedBy: 'person', createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z',
            suggestedText: 'This reads every row. Filter in the query.', suggestedWhy: 'parser fix',
            evidence: [{ kind: 'point', pr: 3, comment: 'c3', author: 'r1' }, { kind: 'accepted', pr: 3, comment: 'accepted-1', author: 'lead@team' }],
        };
        const [journey] = buildLearning({ now, lessons: [], reviewLessons: [decided], stories: [], events: [] }).lessons;
        expect([journey.text, journey.suggestedText]).toEqual(['This reads every row.', { text: 'This reads every row. Filter in the query.', why: 'parser fix' }]);
        const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-reworded-'));
        try {
            execFileSync('git', ['-C', repo, 'init', '-q']);
            execFileSync('git', ['-C', repo, 'config', 'user.email', 'lead@team.example']);
            fs.mkdirSync(path.join(repo, '.rigour'));
            fs.writeFileSync(path.join(repo, '.rigour', 'review-lessons.json'), JSON.stringify({ version: 1, lessons: [decided] }));
            expect(decideReviewLesson(repo, { id: 'c1b2c3d4e5f6', decision: 'reworded' })).toEqual({ id: 'c1b2c3d4e5f6', state: 'verified' });
            expect(readLessons(repo)[0]).toMatchObject({ text: 'This reads every row. Filter in the query.' });
            expect(readLessons(repo)[0].evidence.at(-1)).toMatchObject({ kind: 'reworded', author: 'lead@team.example', detail: 'parser fix; was: This reads every row.' });
        } finally {
            fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        }
    });
});

describe('how far a review lesson reaches, from Studio', () => {
    const fileLesson: ReviewLesson = {
        id: 'd1b2c3d4e5f6', text: 'Filter in the query.', file: 'src/orders.ts', symbols: [], state: 'verified', createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z',
        evidence: [{ kind: 'point', pr: 1, comment: 'c1', author: 'r1' }],
    };
    it('shows the reach on the lesson, and a team standard has no folder to choose', () => {
        const [file] = buildLearning({ now, lessons: [], reviewLessons: [fileLesson], stories: [], events: [] }).lessons;
        expect(file.reach).toEqual({ scope: 'file', hasFile: true });
        const [standard] = buildLearning({ now, lessons: [], reviewLessons: [{ ...fileLesson, file: '', scope: 'repo' }], stories: [], events: [] }).lessons;
        expect(standard.reach).toEqual({ scope: 'repo', hasFile: false });
    });

    it('records a scope with the person\'s git email, and refuses one without an email or with an unknown reach', () => {
        const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-scope-'));
        try {
            execFileSync('git', ['-C', repo, 'init', '-q']);
            execFileSync('git', ['-C', repo, 'config', 'user.email', 'lead@team.example']);
            fs.mkdirSync(path.join(repo, '.rigour'));
            fs.writeFileSync(path.join(repo, '.rigour', 'review-lessons.json'), JSON.stringify({ version: 1, lessons: [fileLesson] }));
            expect(decideReviewLesson(repo, { id: 'd1b2c3d4e5f6', decision: 'scope', to: 'repo' })).toEqual({ id: 'd1b2c3d4e5f6', state: 'verified' });
            expect(readLessons(repo)[0]).toMatchObject({ scope: 'repo' });
            expect(readLessons(repo)[0].evidence.at(-1)).toMatchObject({ kind: 'scoped', author: 'lead@team.example', detail: 'repo: decided in Studio' });
            expect(() => decideReviewLesson(repo, { id: 'd1b2c3d4e5f6', decision: 'scope', to: 'everywhere' })).toThrow('It is file, folder or repo, or a folder or glob');
            fs.mkdirSync(path.join(repo, 'src/jobs'), { recursive: true });
            decideReviewLesson(repo, { id: 'd1b2c3d4e5f6', decision: 'scope', to: 'src/jobs' });
            expect(buildLearning({ now, lessons: [], reviewLessons: readLessons(repo), stories: [], events: [] }).lessons[0].reach).toEqual({ scope: 'folder', hasFile: true, files: 'src/jobs/**' });
            decideReviewLesson(repo, { id: 'd1b2c3d4e5f6', decision: 'reworded', text: 'Filter in SQL, never after a full read.' });
            expect(readLessons(repo)[0].text).toBe('Filter in SQL, never after a full read.');
            decideReviewLesson(repo, { id: 'd1b2c3d4e5f6', decision: 'scope', to: 'repo' });
            execFileSync('git', ['-C', repo, 'config', 'user.email', '']);
            expect(() => decideReviewLesson(repo, { id: 'd1b2c3d4e5f6', decision: 'scope', to: 'file' })).toThrow('no git email is set');
            expect(readLessons(repo)[0].scope).toBe('repo'); // refused: nothing changed
        } finally {
            fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        }
    });
});

describe('a decision made in Studio is one the team sync sends', () => {
    it('records every Studio decision under the git email the sync matches as yours', () => {
        const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-sync-'));
        try {
            execFileSync('git', ['-C', repo, 'init', '-q']);
            execFileSync('git', ['-C', repo, 'config', 'user.email', 'lead@team.example']);
            fs.mkdirSync(path.join(repo, '.rigour'));
            const candidate = (id: string, extra: Partial<ReviewLesson> = {}): ReviewLesson => ({
                id, text: 'Filter in the query.', file: 'src/orders.ts', symbols: [], state: 'candidate', createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-01T00:00:00Z',
                evidence: [{ kind: 'point', pr: 1, comment: `c-${id}`, author: 'reviewer', source: 'person' }], ...extra,
            });
            fs.writeFileSync(path.join(repo, '.rigour', 'review-lessons.json'), JSON.stringify({ version: 1, lessons: [
                candidate('e1b2c3d4e5f6'), candidate('e2b2c3d4e5f6'), candidate('e3b2c3d4e5f6', { suggestedText: 'Filter rows in the query.', suggestedWhy: 'clearer' }),
            ] }));
            decideReviewLesson(repo, { id: 'e1b2c3d4e5f6', decision: 'accepted' });
            decideReviewLesson(repo, { id: 'e2b2c3d4e5f6', decision: 'rejected', why: 'one-off' });
            decideReviewLesson(repo, { id: 'e2b2c3d4e5f6', decision: 'scope', to: 'repo' });
            decideReviewLesson(repo, { id: 'e3b2c3d4e5f6', decision: 'reworded' });

            const rows = decisionRows(readLessons(repo), { repositoryId: 'r', person: personOf(repo), salt: 's' });
            // With no git email, Studio refuses rather than record a decision as nobody, which would never sync.
            execFileSync('git', ['-C', repo, 'config', 'user.email', '']);
            expect(() => decideReviewLesson(repo, { id: 'e1b2c3d4e5f6', decision: 'rejected' })).toThrow('no git email is set in this checkout (git config user.email)');
            expect(readLessons(repo).find(l => l.id === 'e1b2c3d4e5f6')?.state).toBe('verified');
            expect(rows.map(r => [r.lessonId, r.kind]).sort()).toEqual([
                ['e1b2c3d4e5f6', 'accepted'], ['e2b2c3d4e5f6', 'rejected'], ['e2b2c3d4e5f6', 'scoped'], ['e3b2c3d4e5f6', 'reworded'],
            ]);
        } finally {
            fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        }
    });
});

describe('teammates\' decisions, from Studio\'s data', () => {
    it('lists each team decision, and a later team decision that settled a lesson against mine with why mine is not shared', async () => {
        const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-team-'));
        const home = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-team-home-'));
        const saved = process.env.RIGOUR_HOME;
        process.env.RIGOUR_HOME = home;
        try {
            execFileSync('git', ['-C', repo, 'init', '-q']);
            execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', 'https://github.com/acme/api']);
            fs.mkdirSync(path.join(repo, '.rigour'));
            fs.writeFileSync(path.join(repo, '.rigour', 'review-lessons.json'), JSON.stringify({ version: 1, lessons: [{
                id: 'f1b2c3d4e5f6', text: 'Filter in the query.', file: 'src/orders.ts', symbols: [], state: 'verified', createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z',
                evidence: [{ kind: 'point', pr: 1, comment: 'c1', author: 'r1', source: 'person' }, { kind: 'accepted', pr: 1, comment: 'accepted-1', author: 'me@team.example', at: '2026-10-01T00:00:00Z' }],
            }] }));
            // Where the team sync keeps them: the Rigour home, by repository id (the SHA-256 of the origin).
            const cache = path.join(home, '.rigour', 'team-decisions', `${createHash('sha256').update('https://github.com/acme/api').digest('hex')}.json`);
            fs.mkdirSync(path.dirname(cache), { recursive: true });
            fs.writeFileSync(cache, JSON.stringify({ version: 1, sharing: { shares: false, reason: 'member' }, mine: {}, decisions: [
                { id: 'r1', lessonId: 'f1b2c3d4e5f6', kind: 'rejected', name: 'Omar K.', decidedAt: '2026-10-02T00:00:00Z', receivedAt: '2026-10-02T00:00:01Z', detail: 'one-off', points: [] },
            ] }));
            const journey = (await loadLearning(repo, now)).lessons.find(l => l.id === 'f1b2c3d4e5f6')!;
            expect(journey.state).toBe('rejected');
            expect(journey.team).toEqual({
                decisions: [{ kind: 'rejected', name: 'Omar K.', at: '2026-10-02T00:00:01Z', detail: 'one-off' }],
                overruled: { yours: 'accepted', team: { kind: 'rejected', name: 'Omar K.', at: '2026-10-02T00:00:01Z' }, yoursOnly: 'member' },
            });
        } finally {
            if (saved === undefined) delete process.env.RIGOUR_HOME; else process.env.RIGOUR_HOME = saved;
            fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
            fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        }
    });
});

describe('a fresh review candidate, from Studio\'s data', () => {
    it('is something a person can decide; a verified lesson is not', () => {
        const fresh: ReviewLesson = { id: 'c1b2c3d4e5f6', text: 'Filter in the query.', file: 'src/orders.ts', symbols: [], state: 'candidate', createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-01T00:00:00Z', evidence: [{ kind: 'point', pr: 1, comment: 'c1', author: 'r1', source: 'person' }] };
        const [candidate, verified] = buildLearning({ now, lessons: [], reviewLessons: [fresh, { ...fresh, id: 'c2b2c3d4e5f6', text: 'Bound the window.', state: 'verified', evidence: [...fresh.evidence, { kind: 'accepted', pr: 1, comment: 'a', author: 'lead@team.example' }] }], stories: [], events: [] }).lessons
            .sort((a, b) => a.id.localeCompare(b.id));
        expect(candidate).toMatchObject({ id: 'c1b2c3d4e5f6', canDecide: true });
        expect(candidate.takenBack ?? candidate.suggested ?? candidate.reclassified).toBeUndefined();
        expect(verified).toMatchObject({ id: 'c2b2c3d4e5f6', canDecide: false });
    });

    it('Promote from Studio makes it a lesson under the person\'s git email; without one it is refused', () => {
        const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-fresh-'));
        try {
            execFileSync('git', ['-C', repo, 'init', '-q']);
            fs.mkdirSync(path.join(repo, '.rigour'));
            fs.writeFileSync(path.join(repo, '.rigour', 'review-lessons.json'), JSON.stringify({ version: 1, lessons: [
                { id: 'c1b2c3d4e5f6', text: 'Filter in the query.', file: 'src/orders.ts', symbols: [], state: 'candidate', createdAt: '', updatedAt: '', evidence: [{ kind: 'point', pr: 1, comment: 'c1', author: 'r1', source: 'person' }] },
            ] }));
            execFileSync('git', ['-C', repo, 'config', 'user.email', '']);
            expect(() => decideReviewLesson(repo, { id: 'c1b2c3d4e5f6', decision: 'accepted' })).toThrow('no git email is set in this checkout (git config user.email)');
            execFileSync('git', ['-C', repo, 'config', 'user.email', 'lead@team.example']);
            expect(decideReviewLesson(repo, { id: 'c1b2c3d4e5f6', decision: 'accepted' })).toEqual({ id: 'c1b2c3d4e5f6', state: 'verified' });
            expect(readLessons(repo)[0].evidence.at(-1)).toMatchObject({ kind: 'accepted', author: 'lead@team.example', detail: 'decided in Studio' });
        } finally {
            fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        }
    });
});
