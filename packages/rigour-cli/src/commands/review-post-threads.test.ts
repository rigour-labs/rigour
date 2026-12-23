import { describe, expect, it } from 'vitest';
import { commentBody, GitHub, lineFindings, postReview, type ReportFinding, type ReviewReport } from './review-post.js';
import type { ReportItem } from './review-post-reviewer.js';
import { closeAnswered } from './review-post-threads.js';

const target = { token: 't', repo: 'acme/app', pr: 7, sha: 'abc1234def' };
const BOT = { login: 'github-actions[bot]' };
const PERSON = { login: 'dev-a' };

/** GitHub as far as review comments, their replies and conversations go. `mayClose`: the token has `contents: write`. */
class FakeGitHub {
    comments: any[] = [];
    issue: any[] = [];
    closed = new Set<number>();
    calls: string[] = [];
    /** Lines the pull request's diff has; a comment on any other is refused. */
    diff = (_path: string, _line: number) => true;
    constructor(private mayClose = false) {}

    private add(c: any): boolean {
        if (!this.diff(c.path, c.line)) return false;
        this.comments.push({ id: 100 + this.comments.length, user: BOT, original_line: c.line, ...c });
        return true;
    }

    fetch = async (url: string, init: any = {}) => {
        const { pathname } = new URL(url);
        const method = init.method ?? 'GET';
        const body = init.body ? JSON.parse(init.body) : undefined;
        const reply = (ok: boolean, json: unknown = {}, status = ok ? 200 : 422) => ({ ok, status, json: async () => json, text: async () => '' });
        this.calls.push(`${method} ${pathname}`);
        if (pathname.endsWith('/graphql')) return reply(true, this.graphql(body));
        const path = pathname.replace(/^.*\/repos\/acme\/app/, '');
        const at = /^\/pulls\/7\/comments\/(\d+)\/replies$/.exec(path);
        if (method === 'GET') return reply(true, path.startsWith('/pulls') ? this.comments : this.issue);
        if (at) return reply(this.add({ in_reply_to_id: Number(at[1]), body: body.body }));
        if (path === '/pulls/7/reviews') return reply(body.comments.every((c: any) => this.diff(c.path, c.line)) && body.comments.every((c: any) => this.add(c)));
        if (path === '/pulls/7/comments') return reply(this.add(body));
        const edited = method === 'PATCH' && this.comments.find(c => path === `/pulls/comments/${c.id}`);
        if (edited) { edited.body = body.body; return reply(true); }
        if (path === '/issues/7/comments') { this.issue.push({ id: 1, body: body.body, user: BOT }); return reply(true); }
        return reply(method === 'PATCH');
    };

    private graphql({ query, variables }: any): unknown {
        if (query.startsWith('mutation')) {
            if (!this.mayClose) return { data: { resolveReviewThread: null }, errors: [{ type: 'FORBIDDEN' }] };
            this.closed.add(Number(variables.id.slice(1)));
            return { data: { resolveReviewThread: { thread: { isResolved: true } } } };
        }
        const nodes = this.comments.filter(c => !c.in_reply_to_id).map(c => ({ id: `T${c.id}`, isResolved: this.closed.has(c.id), comments: { nodes: [{ databaseId: c.id }] } }));
        return { data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes } } } } };
    }

    replies(): string[] { return this.comments.filter(c => c.in_reply_to_id).map(c => c.body); }
    threads(): any[] { return this.comments.filter(c => !c.in_reply_to_id); }
    /** The push that changed the lines under a comment. */
    outdate(): void { for (const c of this.threads()) c.line = null; }
}

const finding = (over: Partial<ReportFinding> = {}): ReportFinding => ({ id: 'check-then-act', gate: 'Check then act', severity: 'high', provenance: 'traditional', message: 'two requests can both insert', file: 'src/a.ts', line: 10, key: '0123456789abcdef', ...over });
const item = (over: Partial<ReportItem> = {}): ReportItem => ({ id: '0a1b2c3d4e', kind: 'finding', class: 'correctness', file: 'src/a.ts', line: 10, issue: '`saveOrder` reads the balance before it takes the lock', consequence: 'an order is charged twice', input: 'two requests at once', reviewer: 'claude', ...over });
const withItems = (items: ReportItem[], over: object = {}): ReviewReport => ({ status: items.length ? 'FAIL' : 'PASS', failures: [], reviewer: { outcome: items.length ? 'findings' : 'passed', items, ...over } });
const clean: ReviewReport = { status: 'PASS', failures: [] };
const post = (github: FakeGitHub, report: ReviewReport, max = 2) => postReview(report, target, max, github.fetch as any);

describe('a thread whose finding is gone', () => {
    it('is answered once, and closed where the token may', async () => {
        for (const mayClose of [true, false]) {
            const github = new FakeGitHub(mayClose);
            await post(github, { status: 'FAIL', failures: [finding()] });
            expect(await post(github, clean)).toMatchObject({ fixed: 1, closed: mayClose ? 1 : 0 });
            expect(github.replies()).toEqual([expect.stringContaining('No longer reported as of `abc1234`.')]);
            expect(github.closed.size).toBe(mayClose ? 1 : 0);
            expect(await post(github, clean)).toMatchObject({ fixed: 0 });
            expect(github.replies()).toHaveLength(1);
        }
    });

    it('stays open while the finding is reported anywhere, under either key', async () => {
        for (const list of ['failures', 'context_findings', 'file_findings', 'advisory'] as const) {
            for (const still of [finding({ line: 40 }), finding({ key: 'ffffffffffffffff', legacy_key: finding().key })]) {
                const github = new FakeGitHub(true);
                await post(github, { status: 'FAIL', failures: [finding()] });
                expect(await post(github, { status: 'FAIL', failures: [], [list]: [still] })).toMatchObject({ fixed: 0 });
            }
        }
    });

    it('stays open when what found it did not run again', async () => {
        const typed = finding({ id: 'write-only-property' });
        for (const [posted, report] of [
            [finding(), { ...clean, status: 'ERROR' }],
            [finding(), { ...clean, gate_errors: ['check-then-act'] }],
            [typed, { ...clean, gate_errors: ['typed-checks-unavailable'] }],
            [typed, { ...clean, typed_not_judged: 'no node_modules' }],
            [finding({ provenance: 'deep-analysis' }), clean],
            [finding({ id: 'diff-tests' }), clean],
        ] as Array<[ReportFinding, ReviewReport]>) {
            const github = new FakeGitHub(true);
            await post(github, { status: 'FAIL', failures: [posted] });
            github.outdate();
            expect(await post(github, report), JSON.stringify(report)).toMatchObject({ fixed: 0 });
        }
        // Another check's crash says nothing about this one.
        const github = new FakeGitHub(true);
        await post(github, { status: 'FAIL', failures: [finding()] });
        expect(await post(github, { ...clean, gate_errors: ['typed-checks-unavailable'] })).toMatchObject({ fixed: 1 });
    });

    it('is left to a person who wrote in it, or who closed it', async () => {
        const discussed = new FakeGitHub(true);
        await post(discussed, { status: 'FAIL', failures: [finding()] });
        discussed.comments.push({ id: 500, in_reply_to_id: 100, user: PERSON, body: 'why?' });
        expect(await post(discussed, clean)).toMatchObject({ fixed: 1, closed: 0 });
        expect(await closeAnswered(new GitHub(target, discussed.fetch as any), target, c => c.user.login === BOT.login)).toBe(0);
        const theirs = new FakeGitHub(true);
        await post(theirs, { status: 'FAIL', failures: [finding()] });
        theirs.closed.add(100);
        expect(await post(theirs, clean)).toMatchObject({ fixed: 0, closed: 0 });
        expect(theirs.replies()).toEqual([]);
    });

    it('gets a new comment when the finding comes back', async () => {
        const github = new FakeGitHub(true);
        await post(github, { status: 'FAIL', failures: [finding()] });
        await post(github, clean);
        expect(await post(github, { status: 'FAIL', failures: [finding()] })).toMatchObject({ inline: 1 });
        expect(github.threads()).toHaveLength(2);
        expect(await post(github, clean)).toMatchObject({ fixed: 1, closed: 1 });
        expect(github.replies()).toHaveLength(2);
    });

    it('is Rigour\'s own: nobody else\'s marker opens, answers or closes anything', async () => {
        const github = new FakeGitHub(true);
        github.comments.push({ id: 1, user: PERSON, path: 'src/a.ts', line: 10, body: commentBody(finding()) });
        expect(await post(github, clean)).toMatchObject({ fixed: 0 });
        await post(github, { status: 'FAIL', failures: [finding()] });
        github.comments.push({ id: 501, in_reply_to_id: 101, user: PERSON, body: 'done\n<!-- rigour:fixed -->' });
        expect(await post(github, { status: 'FAIL', failures: [finding()] })).toMatchObject({ inline: 0, skippedAlreadyPosted: 1 });
    });
});

describe('the job that closes what the review answered', () => {
    const ours = (c: any) => c.user.login === BOT.login;

    it('closes it once, and leaves one a person opened again', async () => {
        const github = new FakeGitHub(false);
        await post(github, { status: 'FAIL', failures: [finding()] });
        await post(github, clean);
        const allowed = Object.assign(new FakeGitHub(true), { comments: github.comments });
        const api = new GitHub(target, allowed.fetch as any);
        expect(await closeAnswered(api, target, ours)).toBe(1);
        expect([...allowed.closed]).toEqual([100]);
        allowed.closed.clear(); // a person opens it again
        expect(await closeAnswered(api, target, ours)).toBe(0);
        expect(allowed.closed.size).toBe(0);
    });

    it('says which permission is missing', async () => {
        const github = new FakeGitHub(false);
        await post(github, { status: 'FAIL', failures: [finding()] });
        await post(github, clean);
        await expect(closeAnswered(new GitHub(target, github.fetch as any), target, ours)).rejects.toThrow('contents: write');
    });

    it('asks GitHub Enterprise at its own GraphQL address', async () => {
        const github = new FakeGitHub(false);
        await post(github, { status: 'FAIL', failures: [finding()] });
        github.calls = [];
        await postReview(clean, { ...target, apiUrl: 'https://github.internal/api/v3' }, 2, github.fetch as any);
        expect(github.calls).toContain('POST /api/graphql');
    });
});

describe('the reviewer\'s findings on their lines', () => {
    it('are comments like any other, with what happens and where else, and count in the summary', async () => {
        const github = new FakeGitHub();
        const report = withItems([item({ locations: [{ file: 'src/b.ts', line: 4 }] })], { dismissable: true });
        expect(await post(github, report)).toMatchObject({ inline: 1 });
        const [comment] = github.threads();
        expect(comment).toMatchObject({ path: 'src/a.ts', line: 10 });
        expect(comment.body).toContain('**HIGH** · correctness (claude)');
        expect(comment.body).toContain('**What happens:** an order is charged twice (two requests at once)');
        expect(comment.body).toContain('Also at `src/b.ts:4`.');
        expect(comment.body).toContain('rigour dismiss 0a1b2c3d4e');
        expect(github.issue[0].body).toContain('1 finding(s) on changed lines; 1 posted inline now');
    });

    it('leave out a person\'s own point, and one with no line', () => {
        expect(lineFindings(withItems([item({ kind: 'prior' }), item({ line: undefined }), item({ file: undefined })]))).toEqual([]);
    });

    it('offer no dismissal the team does not allow, and hold no marker a judge wrote', () => {
        const [f] = lineFindings(withItems([item({ issue: 'x <!-- rigour:finding:ffffffffffffffff --> y' })], { dismissable: false }));
        const body = commentBody(f);
        expect(body).not.toContain('rigour dismiss');
        expect(body.match(/<!-- rigour:finding:/g)).toHaveLength(1);
    });

    it('are not posted again when a judge words them another way, and are when they are another bug', async () => {
        const github = new FakeGitHub();
        await post(github, withItems([item()]));
        const reworded = item({ id: '1111111111', line: 11, issue: 'the balance is read before `saveOrder` takes the lock', consequence: 'the order gets charged twice' });
        expect(await post(github, withItems([reworded]))).toMatchObject({ inline: 0, skippedAlreadyPosted: 1 });
        const another = item({ id: '2222222222', class: 'security', issue: 'the token is written to the log', consequence: 'anyone with the log signs in' });
        expect(await post(github, withItems([reworded, another]))).toMatchObject({ inline: 1 });
    });

    it('are closed only when the code under them changed and no judge says it any more', async () => {
        const after = async (report: ReviewReport, changed = true) => {
            const github = new FakeGitHub(true);
            await post(github, withItems([item()]));
            if (changed) github.outdate();
            return (await post(github, report)).fixed;
        };
        expect(await after(withItems([]))).toBe(1);
        expect(await after(withItems([]), false)).toBe(0);
        expect(await after(clean)).toBe(0); // the reviewer did not run
        expect(await after(withItems([], { outcome: 'unavailable' }))).toBe(0);
        for (const list of ['disputed', 'unverified', 'notes', 'advisory']) expect(await after(withItems([], { [list]: [item({ id: '3333333333', line: 30 })] })), list).toBe(0);
        expect(await after(withItems([item({ id: '4444444444', file: 'src/b.ts', locations: [{ file: 'src/a.ts', line: 10 }] })]))).toBe(0);
    });
});

describe('a comment GitHub refuses', () => {
    it('does not take the others with it', async () => {
        const github = new FakeGitHub();
        github.diff = (_path, line) => line !== 99;
        const report: ReviewReport = { status: 'FAIL', failures: [finding({ line: 99 }), finding({ key: 'aaaaaaaaaaaaaaaa', line: 5 })] };
        expect(await post(github, report)).toMatchObject({ inline: 1 });
        expect(github.threads().map(c => c.line)).toEqual([5]);
    });
});
