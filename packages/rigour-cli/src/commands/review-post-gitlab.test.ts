import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { reviewPostCommand, type ReportFinding, type ReviewReport } from './review-post.js';
import { gitlabTarget, postToGitLab } from './review-post-gitlab.js';

const HEAD = 'a'.repeat(40);
const NEXT = 'b'.repeat(40);
const target = { token: 'glpat', apiUrl: 'https://gitlab.example.com/api/v4', project: '42', mr: 7, sha: HEAD };
const BOT = { id: 9, username: 'project_42_bot' };
const PERSON = { id: 1, username: 'dev-a' };
/** Line 3 is added, 1, 2 and 4 are not; 4 was 3 before. */
const DIFF = '@@ -1,3 +1,4 @@\n one\n two\n+three\n four\n';

/** GitLab as far as one merge request's threads, notes, versions and files go. */
class FakeGitLab {
    threads: any[] = [];
    files: Record<string, string> = { [`src/a.ts@${HEAD}`]: 'one\ntwo\nthree\nfour\n' };
    versions = [{ id: 5, head_commit_sha: HEAD, base_commit_sha: 'base', start_commit_sha: 'start', diffs: [{ old_path: 'src/old.ts', new_path: 'src/a.ts', diff: DIFF }] }];
    calls: Array<{ method: string; path: string; body: any }> = [];
    private ids = 100;

    fetch = async (url: string, init: any = {}) => {
        const { pathname, searchParams } = new URL(url);
        const method = init.method ?? 'GET';
        const body = init.body ? JSON.parse(init.body) : undefined;
        const reply = (json: unknown, status = 200) => ({ ok: status < 300, status, json: async () => json, text: async () => String(json) });
        expect(init.headers['PRIVATE-TOKEN']).toBe('glpat');
        const p = pathname.replace('/api/v4', '').replace('/projects/42', '');
        this.calls.push({ method, path: p, body });
        if (p === '/user') return reply(BOT);
        const file = /^\/repository\/files\/(.+)\/raw$/.exec(p);
        if (file) {
            const text = this.files[`${decodeURIComponent(file[1])}@${searchParams.get('ref')}`];
            return text === undefined ? reply('', 404) : reply(text);
        }
        const mr = p.replace('/merge_requests/7', '');
        if (mr === '/versions') return reply(this.versions.map(({ diffs: _diffs, ...v }) => v));
        const version = /^\/versions\/(\d+)$/.exec(mr);
        if (version) return reply(this.versions.find(v => v.id === Number(version[1])));
        if (mr === '/discussions' && method === 'GET') return reply(this.threads.slice((Number(searchParams.get('page')) - 1) * 100).slice(0, 100));
        if (mr === '/discussions') return reply(this.start(body.body, body.position), 201);
        if (mr === '/notes') return reply(this.start(body.body), 201);
        const inThread = /^\/discussions\/(\w+)(\/notes)?$/.exec(mr);
        const thread = this.threads.find(t => t.id === inThread?.[1]);
        if (thread && inThread![2]) { thread.notes.push({ id: this.ids++, author: BOT, body: body.body }); return reply({}, 201); }
        if (thread) { thread.notes[0].resolved = body.resolved; return reply({}); }
        const note = this.threads.flatMap(t => t.notes).find(n => mr === `/notes/${n.id}`);
        if (note && method === 'PUT') { note.body = body.body; return reply({}); }
        return reply('', 404);
    };

    start(body: string, position?: any, author: any = BOT) {
        const thread = { id: `d${this.ids}`, notes: [{ id: this.ids++, author, body, ...(position ? { position: { ...position } } : {}) } as any] };
        this.threads.push(thread);
        return thread;
    }

    onLines(): any[] { return this.threads.filter(t => t.notes[0].position); }
    summaries(): string[] { return this.threads.filter(t => !t.notes[0].position).map(t => t.notes[0].body); }
}

const finding = (over: Partial<ReportFinding> = {}): ReportFinding => ({ id: 'check-then-act', gate: 'Check then act', severity: 'high', provenance: 'traditional', message: 'two requests can both insert', checks: ['check-then-act'], file: 'src/a.ts', line: 3, key: '0123456789abcdef', ...over });
const failing = (...failures: ReportFinding[]): ReviewReport => ({ status: 'FAIL', failures });
const clean: ReviewReport = { status: 'PASS', failures: [], checks_run: ['check-then-act'] };
const reviewed = (items: any[]): ReviewReport => ({ status: items.length ? 'FAIL' : 'PASS', failures: [], reviewer: { outcome: items.length ? 'findings' : 'passed', items } });
const post = (gitlab: FakeGitLab, report: ReviewReport, sha = HEAD, max = 2) => postToGitLab(report, { ...target, sha }, max, gitlab.fetch as any);

describe('review-post on a GitLab merge request', () => {
    it('starts a thread on an added line, by the push the review read, and one summary note', async () => {
        const gitlab = new FakeGitLab();
        const result = await post(gitlab, failing(finding()));
        expect(result).toMatchObject({ inline: 1, summaryUpdated: true });
        expect(gitlab.onLines()[0].notes[0].position).toEqual({ position_type: 'text', base_sha: 'base', start_sha: 'start', head_sha: HEAD, old_path: 'src/old.ts', new_path: 'src/a.ts', new_line: 3 });
        expect(gitlab.onLines()[0].notes[0].body).toContain('two requests can both insert');
        expect(gitlab.onLines()[0].notes[0].body).not.toContain('/rigour not a bug'); // nothing reads replies here yet
        expect(gitlab.summaries()).toHaveLength(1);
        expect(gitlab.summaries()[0]).toContain("The rest are in the review job's report");
    });

    it('names an unchanged line by both its numbers, and leaves one outside the diff to the summary', async () => {
        const gitlab = new FakeGitLab();
        const result = await post(gitlab, failing(finding({ line: 4 }), finding({ key: 'fedcba9876543210', line: 90 }), finding({ key: 'aaaa', file: 'src/other.ts' })), HEAD, 5);
        expect(result.inline).toBe(1);
        expect(gitlab.onLines()[0].notes[0].position).toMatchObject({ new_line: 4, old_line: 3 });
    });

    it('posts on no line once a newer push replaced the one it read', async () => {
        const gitlab = new FakeGitLab();
        expect(await post(gitlab, failing(finding()), 'c'.repeat(40))).toMatchObject({ inline: 0, summaryUpdated: true });
    });

    it('posts each finding once, edits its summary in place, then answers and closes the thread', async () => {
        const gitlab = new FakeGitLab();
        await post(gitlab, failing(finding()));
        expect(await post(gitlab, failing(finding()))).toMatchObject({ inline: 0, skippedAlreadyPosted: 1 });
        expect(await post(gitlab, clean, NEXT)).toMatchObject({ fixed: 1, closed: 1 });
        const [thread] = gitlab.onLines();
        expect(thread.notes[1].body).toContain('No longer reported as of `bbbbbbb`');
        expect(thread.notes[0].resolved).toBe(true);
        expect(gitlab.summaries()).toHaveLength(1);
        expect(gitlab.summaries()[0]).toContain('PASS');
        expect(await post(gitlab, clean, NEXT)).toMatchObject({ fixed: 0, closed: 0 });
    });

    it('answers a thread a person wrote in, and leaves closing it to them', async () => {
        const gitlab = new FakeGitLab();
        await post(gitlab, failing(finding()));
        gitlab.onLines()[0].notes.push({ id: 900, author: PERSON, body: 'looking' }, { id: 901, author: PERSON, body: 'changed this line', system: true });
        expect(await post(gitlab, clean, NEXT)).toMatchObject({ fixed: 1, closed: 0 });
        expect(gitlab.onLines()[0].notes[0].resolved).toBeUndefined();
    });

    it("takes a marker for its own only from its own user", async () => {
        const gitlab = new FakeGitLab();
        await post(gitlab, failing(finding()));
        const copied = gitlab.onLines()[0].notes[0];
        copied.author = PERSON;
        gitlab.threads.find(t => !t.notes[0].position).notes[0].author = PERSON;
        expect(await post(gitlab, failing(finding()))).toMatchObject({ inline: 1, skippedAlreadyPosted: 0 });
        expect(gitlab.summaries()).toHaveLength(2);
    });

    it("closes a reviewer's thread only once the line it is on is gone too", async () => {
        const item = { id: '0a1b2c3d4e', kind: 'finding', class: 'correctness', file: 'src/a.ts', line: 3, issue: 'reads the balance before it takes the lock', reviewer: 'claude' };
        const gitlab = new FakeGitLab();
        await post(gitlab, reviewed([item]));
        gitlab.files[`src/a.ts@${NEXT}`] = 'zero\none\n  three\n';
        expect(await post(gitlab, reviewed([]), NEXT)).toMatchObject({ fixed: 0 }); // moved, not changed
        gitlab.files[`src/a.ts@${NEXT}`] = 'one\ntwo\nthree, locked\n';
        expect(await post(gitlab, reviewed([]), NEXT)).toMatchObject({ fixed: 1, closed: 1 });
    });

    it('finds its summary past the first page of threads', async () => {
        const gitlab = new FakeGitLab();
        for (let i = 0; i < 100; i++) gitlab.start('a note', undefined, PERSON);
        await post(gitlab, clean);
        await post(gitlab, clean);
        expect(gitlab.threads).toHaveLength(101);
    });

    it('runs no command a finding or a file name holds', async () => {
        const gitlab = new FakeGitLab();
        await post(gitlab, failing(finding({ message: 'bad, see src/a.ts\n// comment\n/ alone\n/merge\n  /approve\r\n```\n/close\n```', suggestion: 'a/b' })));
        const body = gitlab.onLines()[0].notes[0].body;
        expect(body).not.toMatch(/^[^\S\n]*\/[a-z]/m);
        expect(body).toContain('a/b');
        expect(body).toContain('see src/a.ts\n// comment\n/ alone\n');
    });

    it('says what a refused token needs, and offline reaches only a server of your own', async () => {
        const refused = async () => ({ ok: false, status: 401, json: async () => ({}), text: async () => '' });
        await expect(postToGitLab(clean, target, 2, refused as any)).rejects.toThrow('api scope');
        vi.stubEnv('RIGOUR_OFFLINE', '1');
        expect(() => postToGitLab(clean, { ...target, apiUrl: 'https://gitlab.com/api/v4' }, 2, refused as any)).toThrow('gitlab.com');
        await expect(postToGitLab(clean, target, 2, refused as any)).rejects.toThrow('api scope');
    });
});

describe('the merge request a pipeline runs for', () => {
    const env = { GITLAB_CI: 'true', CI_API_V4_URL: target.apiUrl, CI_PROJECT_ID: '42', CI_COMMIT_SHA: NEXT, CI_MERGE_REQUEST_IID: '7', RIGOUR_GITLAB_TOKEN: 'glpat' };
    afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

    it("is the merge request's project and its own head, also from a merged results pipeline", () => {
        expect(gitlabTarget(env)).toEqual({ ...target, sha: NEXT });
        expect(gitlabTarget({ ...env, CI_MERGE_REQUEST_PROJECT_ID: '41', CI_MERGE_REQUEST_SOURCE_BRANCH_SHA: HEAD })).toMatchObject({ project: '41', sha: HEAD });
    });

    it('says what is missing', () => {
        expect(() => gitlabTarget({ ...env, CI_MERGE_REQUEST_IID: '' })).toThrow('merge_request_event');
        expect(() => gitlabTarget({ ...env, RIGOUR_GITLAB_TOKEN: '' })).toThrow('project access token');
    });

    it('is where the command posts, and it refuses what only GitHub has', async () => {
        for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
        vi.stubEnv('GITHUB_ACTIONS', '');
        const gitlab = new FakeGitLab();
        vi.stubGlobal('fetch', gitlab.fetch);
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gitlab-post-'));
        try {
            const report = path.join(dir, 'report.json');
            fs.writeFileSync(report, JSON.stringify(clean));
            await reviewPostCommand({ report });
            expect(gitlab.summaries()).toHaveLength(1);
            await expect(reviewPostCommand({ report, as: 'check-run' })).rejects.toThrow('On GitLab');
        } finally {
            log.mockRestore();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});
