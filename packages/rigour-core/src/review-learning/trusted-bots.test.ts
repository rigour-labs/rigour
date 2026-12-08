import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConfigSchema } from '../types/index.js';
import { learnFromReviews, type TrustedBot } from './learn-from-reviews.js';
import { decideLesson, lessonState, quietBotCandidate, readLessons, type LessonEvidence, type ReviewLesson } from './lessons.js';
import { lessonsForDiff } from './team-lessons.js';

let repo: string;
const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
const api = 'https://api.github.com/repos/acme/app';
const MARKER = '<!-- acme-review -->';
const OUR_BOT = { login: 'acme-review[bot]', type: 'Bot' };
const OTHER_BOT = { login: 'review-helper[bot]', type: 'Bot' };

beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'trusted-bots-'));
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'dev-a@example.com');
    git('config', 'user.name', 'dev-a');
    fs.mkdirSync(path.join(repo, 'src'));
    git('commit', '-q', '--allow-empty', '-m', 'base');
    fs.writeFileSync(path.join(repo, 'src/orders.ts'), 'export async function save(db, order) {\n  await db.insert(order);\n}\n');
    git('add', '-A');
    git('commit', '-qm', 'pr head');
});
afterEach(() => { fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

/** One merged pull request reviewed by our bot (with and without its marker), another bot and a person. */
function github(head: string) {
    const pages: Record<string, unknown> = {
        [`${api}/pulls?state=closed&sort=updated&direction=desc&per_page=100&page=1`]: [{ number: 7, merged_at: '2026-10-01T00:00:00Z', merge_commit_sha: head, user: { login: 'dev-a' } }],
        [`${api}/pulls?state=closed&sort=updated&direction=desc&per_page=100&page=2`]: [],
        [`${api}/pulls/7/comments?per_page=100`]: [
            { id: 11, created_at: '2026-08-30T00:00:00Z', author_association: 'MEMBER', path: 'src/orders.ts', original_line: 2, original_commit_id: head, body: `**Make the insert idempotent on the order id so a retry does not duplicate it.**\n${MARKER}`, user: OUR_BOT },
            { id: 12, created_at: '2026-08-30T00:00:00Z', author_association: 'MEMBER', path: 'src/orders.ts', original_line: 2, original_commit_id: head, body: '**Wrap the database insert in a transaction with the audit write.**', user: OUR_BOT },
            { id: 13, created_at: '2026-08-30T00:00:00Z', author_association: 'MEMBER', path: 'src/orders.ts', original_line: 2, original_commit_id: head, body: '**Rename the variable order to orderRow for clarity.**', user: OTHER_BOT },
        ],
        [`${api}/pulls/7/reviews?per_page=100`]: [],
    };
    return async (url: string) => ({ ok: url in pages, status: url in pages ? 200 : 404, json: async () => pages[url] });
}

const learn = (trustedBots: TrustedBot[]) => learnFromReviews(repo, { token: 't', repo: 'acme/app', fetch: github(git('rev-parse', 'HEAD')), trustedBots });
const byText = (start: string) => readLessons(repo).find(l => l.text.startsWith(start))!;

describe('a trusted review bot', () => {
    it('counts only the listed bot, and only its comments carrying the marker when one is named', async () => {
        const result = await learn([{ login: 'acme-review[bot]', marker: MARKER }]);
        expect(result.candidates).toEqual({ person: 0, bot: 3, trusted: 1 });
        expect(byText('Make the insert idempotent').evidence[0]).toMatchObject({ source: 'bot', trusted: true });
        expect(byText('Wrap the database insert').evidence[0].trusted).toBeUndefined(); // our login, no marker: anyone using the login could post it
        expect(byText('Rename the variable').evidence[0].trusted).toBeUndefined();
    });

    it('is listed and served like a person\'s candidate, while other bots stay hidden', async () => {
        await learn([{ login: 'ACME-review[bot]', marker: MARKER }]); // logins compare without case
        expect(quietBotCandidate(byText('Make the insert idempotent'))).toBe(false);
        expect(quietBotCandidate(byText('Rename the variable'))).toBe(true);
        const diff = '+++ b/src/orders.ts\n@@ -1,0 +1,1 @@\n+  await db.insert(other);\n';
        const served = lessonsForDiff(repo, diff, 'all').map(l => l.text);
        expect(served.some(t => t.startsWith('Make the insert idempotent'))).toBe(true);
        expect(served.some(t => t.startsWith('Rename the variable'))).toBe(false);
        expect(lessonsForDiff(repo, diff, 'verified')).toEqual([]); // a candidate still, until a person decides
    });

    it('never promotes on its own: recurrence counts only people; a person promotes it', async () => {
        const point = (pr: number, prAuthor: string, source: 'bot' | 'person', author: string, trusted?: true): LessonEvidence => ({ kind: 'point', pr, comment: `c${pr}`, author, source, prAuthor, ...(trusted ? { trusted } : {}), postedAt: `2026-10-0${pr}T00:00:00Z` });
        const lesson = (...evidence: LessonEvidence[]): ReviewLesson => ({ id: 'l1', text: 'Make the insert idempotent', file: 'src/orders.ts', symbols: [], state: 'candidate', evidence, createdAt: '', updatedAt: '' });
        expect(lessonState(lesson(point(1, 'dev-a', 'person', 'reviewer-a'), point(2, 'dev-b', 'person', 'reviewer-b')))).toMatchObject({ state: 'verified', promotedBy: 'recurrence' });
        expect(lessonState(lesson(point(1, 'dev-a', 'bot', 'acme-review[bot]', true), point(2, 'dev-b', 'bot', 'acme-review[bot]', true)))).toEqual({ state: 'candidate' });
        expect(lessonState(lesson(point(1, 'dev-a', 'person', 'reviewer-a'), point(2, 'dev-b', 'bot', 'acme-review[bot]', true)))).toEqual({ state: 'candidate' });
        await learn([{ login: 'acme-review[bot]', marker: MARKER }]);
        decideLesson(repo, byText('Make the insert idempotent').id, 'accepted', 'reviewer-a@example.com');
        expect(byText('Make the insert idempotent')).toMatchObject({ state: 'verified', promotedBy: 'person' });
    });

    it('follows the team\'s list as it is now when the reviews are read again', async () => {
        await learn([{ login: 'acme-review[bot]', marker: MARKER }]);
        expect(byText('Make the insert idempotent').evidence[0].trusted).toBe(true);
        await learn([]);
        expect(byText('Make the insert idempotent').evidence[0].trusted).toBeUndefined();
        expect(quietBotCandidate(byText('Make the insert idempotent'))).toBe(true);
    });

    it('is configured in rigour.yml under review.trusted_bots, empty by default', () => {
        expect(ConfigSchema.parse({}).review.trusted_bots).toEqual([]);
        expect(ConfigSchema.parse({ review: { trusted_bots: [{ login: 'acme-review[bot]', marker: MARKER }] } }).review.trusted_bots).toEqual([{ login: 'acme-review[bot]', marker: MARKER }]);
        expect(() => ConfigSchema.parse({ review: { trusted_bots: [{ marker: MARKER }] } })).toThrow();
    });
});
