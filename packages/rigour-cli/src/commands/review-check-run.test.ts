import { describe, expect, it } from 'vitest';
import { postCheckRun } from './review-check-run.js';

const CHECK_RUN_NAME = 'Rigour review';
import { postReview, type ReportFinding, type ReviewReport } from './review-post.js';

const target = { token: 't', repo: 'acme/app', pr: 7, sha: 'abc123' };
const BOT = { login: 'github-actions[bot]' };

function finding(i: number, over: Partial<ReportFinding> = {}): ReportFinding {
    return { id: `f${i}`, gate: 'Gate', severity: 'medium', provenance: 'traditional', message: `problem ${i}`, file: 'src/a.ts', line: i + 1, ...over };
}

/** A GitHub that keeps check runs per commit (annotations appended, as GitHub does) and the pull request's comments. */
function fakeChecks(options: { refuse?: number; failCompletes?: number } = {}) {
    let failCompletes = options.failCompletes ?? 0;
    const runs: Array<{ id: number; head_sha: string; name: string; external_id: string; status: string; conclusion?: string; annotations: any[]; output?: any; app: { slug: string } }> = [];
    const issue: any[] = [];
    const calls: Array<{ method: string; path: string; body?: any }> = [];
    const fetchImpl = async (url: string, init: any = {}) => {
        const path = url.replace('https://api.github.com/repos/acme/app', '').replace(/\?.*$/, '');
        const method = init.method ?? 'GET';
        const body = init.body ? JSON.parse(init.body) : undefined;
        calls.push({ method, path, body });
        const reply = (status: number, json: unknown = {}) => ({ ok: status < 300, status, json: async () => json, text: async () => '' });
        if (options.refuse) return reply(options.refuse);
        if (method === 'GET' && path === '/commits/abc123/check-runs') {
            const name = new URL(url).searchParams.get('check_name');
            return reply(200, { total_count: runs.length, check_runs: runs.filter(r => r.head_sha === 'abc123' && r.name === name) });
        }
        if (method === 'POST' && path === '/check-runs') {
            expect(body.output.annotations.length).toBeLessThanOrEqual(50);
            const run = { id: runs.length + 1, head_sha: body.head_sha, name: body.name, external_id: body.external_id, status: body.status, annotations: [...body.output.annotations], output: body.output, app: { slug: 'github-actions' } };
            runs.push(run);
            return reply(201, { id: run.id });
        }
        const run = method === 'PATCH' && runs.find(r => path === `/check-runs/${r.id}`);
        if (run && body.status === 'completed' && failCompletes > 0) {
            failCompletes--;
            return reply(502);
        }
        if (run) {
            expect(body.output.annotations?.length ?? 0).toBeLessThanOrEqual(50);
            run.annotations.push(...(body.output.annotations ?? []));
            Object.assign(run, { output: body.output, ...(body.status ? { status: body.status } : {}), ...(body.conclusion ? { conclusion: body.conclusion } : {}) });
            return reply(200, { id: run.id });
        }
        if (method === 'GET' && (path === '/pulls/7/comments' || path === '/issues/7/comments')) return reply(200, path.startsWith('/issues') ? issue : []);
        if (method === 'POST' && path === '/issues/7/comments') { issue.push({ id: 1, body: body.body, user: BOT }); return reply(201); }
        return reply(404);
    };
    return { fetchImpl, runs, calls, issue };
}

const many: ReviewReport = { status: 'FAIL', failures: Array.from({ length: 120 }, (_, i) => finding(i)) };

describe('postCheckRun', () => {
    it('annotates every finding in batches of 50 and completes the run', async () => {
        const gh = fakeChecks();
        const result = await postCheckRun(many, target, gh.fetchImpl);
        expect(result).toMatchObject({ name: CHECK_RUN_NAME, created: true, annotated: 120 });
        expect(gh.runs).toHaveLength(1);
        expect(gh.runs[0]).toMatchObject({ head_sha: 'abc123', status: 'completed', conclusion: 'neutral' });
        expect(gh.runs[0].annotations).toHaveLength(120);
        expect(gh.calls.filter(c => c.method === 'POST' || c.method === 'PATCH').map(c => c.body.output.annotations?.length ?? 0)).toEqual([50, 50, 20, 0]);
    });

    it('is idempotent per head commit: the same findings again update the run and add no annotation', async () => {
        const gh = fakeChecks();
        await postCheckRun(many, target, gh.fetchImpl);
        const again = await postCheckRun(many, target, gh.fetchImpl);
        expect(again).toMatchObject({ created: false, id: 1 });
        expect(gh.runs).toHaveLength(1);
        expect(gh.runs[0].annotations).toHaveLength(120);
        // Different findings on the same commit: a new run under the same name, never more annotations on the old one.
        await postCheckRun({ status: 'FAIL', failures: [finding(1)] }, target, gh.fetchImpl);
        expect(gh.runs.map(r => r.annotations.length)).toEqual([120, 1]);
    });

    it('never counts a run another app made with the same name as its own', async () => {
        const gh = fakeChecks();
        await postCheckRun(many, target, gh.fetchImpl);
        gh.runs[0].app.slug = 'someone-else';
        expect(await postCheckRun(many, target, gh.fetchImpl)).toMatchObject({ created: true });
        expect(gh.runs).toHaveLength(2);
    });

    it('concludes success only on PASS; FAIL and ERROR are neutral unless the check blocks', async () => {
        const conclusion = async (status: string, blocking: boolean) => {
            const gh = fakeChecks();
            await postCheckRun({ status, failures: [finding(1)] }, target, gh.fetchImpl, { blocking });
            return gh.runs[0].conclusion;
        };
        expect(await conclusion('PASS', false)).toBe('success');
        expect(await conclusion('FAIL', false)).toBe('neutral');
        expect(await conclusion('ERROR', false)).toBe('neutral');
        expect(await conclusion('FAIL', true)).toBe('failure');
        expect(await conclusion('ERROR', true)).toBe('failure');
    });

    it('maps severity to the annotation level and anchors on the anchor line', async () => {
        const gh = fakeChecks();
        await postCheckRun({ status: 'FAIL', failures: [finding(0, { severity: 'high', line: 30, anchor_line: 32, suggestion: 'lock first' }), finding(1, { severity: 'low' })] }, target, gh.fetchImpl);
        expect(gh.runs[0].annotations[0]).toEqual({
            path: 'src/a.ts', start_line: 32, end_line: 32, annotation_level: 'failure', title: 'HIGH · Gate', message: 'problem 0\n\nFix: lock first',
        });
        expect(gh.runs[0].annotations[1].annotation_level).toBe('notice');
    });

    it('says why when the token cannot write checks (a fork), and posts nothing', async () => {
        const gh = fakeChecks({ refuse: 403 });
        const result = await postCheckRun(many, target, gh.fetchImpl);
        expect(result).toMatchObject({ created: false, annotated: 0 });
        expect(result.error).toMatch(/listing check runs: HTTP 403: the token needs `checks: write`/);
    });

    it('retries completing the run once when GitHub refuses, and then concludes it as asked', async () => {
        const gh = fakeChecks({ failCompletes: 1 });
        const result = await postCheckRun({ status: 'FAIL', failures: [finding(1)] }, target, gh.fetchImpl, { blocking: true });
        expect(result.error).toBeUndefined();
        expect(gh.runs[0]).toMatchObject({ status: 'completed', conclusion: 'failure' });
    });

    it('never leaves the run in progress: past the retry it completes neutral, saying the result could not be posted', async () => {
        const gh = fakeChecks({ failCompletes: 2 });
        const result = await postCheckRun({ status: 'FAIL', failures: [finding(1)] }, target, gh.fetchImpl, { blocking: true });
        expect(gh.runs[0]).toMatchObject({ status: 'completed', conclusion: 'neutral' });
        expect(gh.runs[0].output.title).toBe('The review result could not be posted');
        expect(gh.runs[0].output.summary).toMatch(/could not be posted.*HTTP 502/s);
        expect(result.error).toMatch(/completing the check run: HTTP 502.*concluded neutral/);
        const stuck = fakeChecks({ failCompletes: 3 });
        const left = await postCheckRun({ status: 'FAIL', failures: [finding(1)] }, target, stuck.fetchImpl);
        expect(stuck.runs[0].status).toBe('in_progress');
        expect(left.error).toMatch(/left in progress/);
    });

    it('keeps the summary comment, saying the findings are on the check run, with no inline comment', async () => {
        const gh = fakeChecks();
        const run = await postCheckRun(many, target, gh.fetchImpl);
        const posted = await postReview({ ...many, check_run: run }, target, 0, gh.fetchImpl);
        expect(posted.inline).toBe(0);
        expect(gh.calls.some(c => c.path === '/pulls/7/reviews')).toBe(false);
        expect(gh.issue[0].body).toContain('120 finding(s) on changed lines, annotated on the check run **Rigour review**.');
    });
});
