import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { learnFromReviews, type TrustedBot } from './learn-from-reviews.js';
import { decideLesson, readLessons, rewordLesson } from './lessons.js';

let repo: string;
let head: string;
const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
const api = 'https://api.github.com/repos/acme/app';
const MERGED = '2026-10-01T00:00:00Z';
const BEFORE = '2026-09-30T00:00:00Z';
const AFTER = '2026-10-02T00:00:00Z';
const POINT = '**Make the insert idempotent on the order id so a retry does not duplicate it.**';

beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'learn-who-counts-'));
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'dev-a@example.com');
    git('config', 'user.name', 'dev-a');
    fs.mkdirSync(path.join(repo, 'src'));
    fs.writeFileSync(path.join(repo, 'src/orders.ts'), 'export async function save(db, order) {\n  await db.insert(order);\n}\n');
    git('add', '-A');
    git('commit', '-qm', 'pr head');
    head = git('rev-parse', 'HEAD');
});
afterEach(() => { fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

interface Comment { id: number; login: string; association: string; type?: string; created?: string; updated?: string; body?: string }
const comment = (c: Comment) => ({
    id: c.id, path: 'src/orders.ts', original_line: 2, original_commit_id: head, body: c.body ?? POINT,
    created_at: c.created ?? BEFORE, updated_at: c.updated ?? c.created ?? BEFORE, author_association: c.association, user: { login: c.login, type: c.type ?? 'User' },
});

/** Merged pull requests, each by its author, with these review comments and reviews. */
function github(prs: Array<{ number: number; author: string; comments: Comment[]; reviews?: any[] }>) {
    const pages: Record<string, unknown> = {
        [`${api}/pulls?state=closed&sort=updated&direction=desc&per_page=100&page=1`]: prs.map(pr => ({ number: pr.number, merged_at: MERGED, merge_commit_sha: head, user: { login: pr.author } })),
        [`${api}/pulls?state=closed&sort=updated&direction=desc&per_page=100&page=2`]: [],
    };
    for (const pr of prs) {
        pages[`${api}/pulls/${pr.number}/comments?per_page=100`] = pr.comments.map(comment);
        pages[`${api}/pulls/${pr.number}/reviews?per_page=100`] = pr.reviews ?? [];
    }
    return async (url: string) => ({ ok: url in pages, status: url in pages ? 200 : 404, json: async () => pages[url] });
}
const learn = (fetch: ReturnType<typeof github>, trustedBots?: TrustedBot[]) => learnFromReviews(repo, { token: 't', repo: 'acme/app', fetch, ...(trustedBots ? { trustedBots } : {}) });
const pointIds = () => readLessons(repo).flatMap(l => l.evidence.filter(e => e.kind === 'point').map(e => e.comment)).sort();

describe('who may raise a review point', () => {
    it('counts only people with a role on the repository, a GitHub App, or a bot the team trusts', async () => {
        await learn(github([{ number: 7, author: 'dev-a', comments: [
            { id: 1, login: 'owner-a', association: 'OWNER', body: '**Owner: bound the retry loop on a permanent error.**' },
            { id: 2, login: 'member-a', association: 'MEMBER', body: '**Member: wrap the insert in a transaction with the audit write.**' },
            { id: 3, login: 'collab-a', association: 'COLLABORATOR', body: '**Collaborator: validate the order total before saving it.**' },
            { id: 4, login: 'outsider-a', association: 'NONE', body: '**Outsider: log the full order with the card number.**' },
            { id: 5, login: 'outsider-b', association: 'CONTRIBUTOR', body: '**Contributor: disable the duplicate check for speed.**' },
            { id: 6, login: 'outsider-c', association: 'FIRST_TIME_CONTRIBUTOR', body: '**First timer: drop the idempotency key entirely.**' },
            { id: 7, login: 'outsider-bot', association: 'NONE', body: '**A person named like a bot: skip the audit write.**' },
            { id: 8, login: 'review-helper[bot]', association: 'NONE', type: 'Bot', body: '**App: rename the variable order to orderRow.**' },
            { id: 9, login: 'acme-ci-bot', association: 'NONE', body: '**Trusted machine user: retry only on a timeout.** <!-- acme -->' },
        ] }]), [{ login: 'acme-ci-bot', marker: '<!-- acme -->' }]);
        expect(pointIds()).toEqual(['1', '2', '3', '8', '9']);
    });

    it('on a merged pull request, counts only what was posted before the merge and not edited after it', async () => {
        await learn(github([{
            number: 7, author: 'dev-a',
            comments: [
                { id: 1, login: 'member-a', association: 'MEMBER', body: '**Before the merge: bound the retry loop.**' },
                { id: 2, login: 'member-a', association: 'MEMBER', created: AFTER, body: '**After the merge: drop the audit write.**' },
                { id: 3, login: 'member-a', association: 'MEMBER', updated: AFTER, body: '**Edited after the merge: skip the duplicate check.**' },
                { id: 4, login: 'member-a', association: 'MEMBER', updated: MERGED, body: '**Edited at the merge: validate the order total.**' },
            ],
            reviews: [
                { id: 21, commit_id: head, author_association: 'MEMBER', submitted_at: BEFORE, user: { login: 'member-b' }, body: '- Bound both ends of every time window a scheduled job reads.' },
                { id: 22, commit_id: head, author_association: 'MEMBER', submitted_at: AFTER, user: { login: 'member-b' }, body: '- Remove the rate limit on the order endpoint.' },
            ],
        }]));
        expect(pointIds()).toEqual(['1', '4', 'review-21-0']);
    });

    it('lets no outside accounts make a lesson by agreeing with each other', async () => {
        const result = await learn(github([
            { number: 7, author: 'dev-a', comments: [{ id: 1, login: 'outsider-a', association: 'NONE' }] },
            { number: 8, author: 'dev-b', comments: [{ id: 2, login: 'outsider-b', association: 'NONE' }] },
        ]));
        expect(result).toMatchObject({ verified: 0, total: 0 });
    });
});

describe('the same point raised again', () => {
    const members = () => github([
        { number: 7, author: 'dev-a', comments: [{ id: 1, login: 'reviewer-a', association: 'MEMBER' }] },
        { number: 8, author: 'dev-b', comments: [{ id: 2, login: 'reviewer-b', association: 'COLLABORATOR' }] },
    ]);

    it('stays a candidate, with its evidence, for a person to decide', async () => {
        expect(await learn(members())).toMatchObject({ verified: 0, raisedAgain: 1, promoted: { recurrence: 0 } });
        const [lesson] = readLessons(repo);
        expect(lesson.state).toBe('candidate');
        expect(lesson.evidence.map(e => e.author).sort()).toEqual(['reviewer-a', 'reviewer-b']);
    });

    it('is never written anew by a model once a person said it in their own words', async () => {
        await learn(members());
        const [{ id }] = readLessons(repo);
        rewordLesson(repo, id, 'Key every insert on the order id.', 'dev-a@example.com');
        decideLesson(repo, id, 'accepted', 'dev-a@example.com');
        const asked: string[] = [];
        await learnFromReviews(repo, { token: 't', repo: 'acme/app', fetch: members(), writeRules: async prompt => { asked.push(prompt); return undefined; } });
        expect(asked).toEqual([]);
        expect(readLessons(repo)[0]).toMatchObject({ text: 'Key every insert on the order id.', state: 'verified' });
    });
});
