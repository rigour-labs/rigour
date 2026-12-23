/**
 * `rigour review-post` in a GitLab merge request pipeline: the same few inline comments and one summary as on GitHub,
 * as threads and a note on the merge request.
 *
 * A job's own token can only read notes, so this one needs RIGOUR_GITLAB_TOKEN: a project access token with the `api`
 * scope, whose own bot user is then the author Rigour recognises. Closing a thread needs nothing more.
 */
import { forgeApiOfflineRefusal } from '@rigour-labs/core';
import { commentBody, postTo, type Fetch, type PostResult, type ReportFinding, type ReviewReport } from './review-post.js';
import { SUMMARY_MARKER } from './review-post-summary.js';
import type { Forge, LineComment } from './review-post-forge.js';

export interface GitLabTarget {
    token: string;
    /** The API's root, as CI_API_V4_URL gives it. */
    apiUrl: string;
    /** The project the merge request is in, which is not the one its branch is in when that is a fork. */
    project: string;
    mr: number;
    /** The commit the review read. */
    sha: string;
}

/** The merge request a pipeline runs for, from GitLab's own variables. */
export function gitlabTarget(env: NodeJS.ProcessEnv = process.env): GitLabTarget {
    const value = (name: string) => env[name]?.trim() ?? '';
    const mr = Number(value('CI_MERGE_REQUEST_IID'));
    if (!mr) throw new Error('review-post needs a merge request pipeline: run the job with `if: $CI_PIPELINE_SOURCE == "merge_request_event"` (docs/GITLAB.md).');
    const token = value('RIGOUR_GITLAB_TOKEN');
    if (!token) throw new Error("review-post needs RIGOUR_GITLAB_TOKEN, a project access token with the api scope: GitLab's own job token cannot comment (docs/GITLAB.md). A fork's pipeline does not get it.");
    // A merged results pipeline checks out a merge commit; the merge request's own head is the source branch's.
    const sha = value('CI_MERGE_REQUEST_SOURCE_BRANCH_SHA') || value('CI_COMMIT_SHA');
    const project = value('CI_MERGE_REQUEST_PROJECT_ID') || value('CI_PROJECT_ID');
    const apiUrl = value('CI_API_V4_URL');
    if (!apiUrl || !project || !sha) throw new Error('review-post runs in GitLab CI: CI_API_V4_URL, CI_PROJECT_ID and CI_COMMIT_SHA are required.');
    return { token, apiUrl, project, mr, sha };
}

/** Posts the report on the merge request, as postReview does on a pull request. */
export function postToGitLab(report: ReviewReport, target: GitLabTarget, maxComments = 2, fetchImpl: Fetch = fetch as unknown as Fetch): Promise<PostResult> {
    return postTo(new GitLabForge(target, fetchImpl), report, maxComments);
}

/** One push of the merge request, as GitLab keeps them. */
interface Version { id: number; head_commit_sha: string; base_commit_sha: string; start_commit_sha: string; diffs?: FileDiff[] }
interface FileDiff { old_path: string; new_path: string; diff?: string }

const PAGE_SIZE = 100;
/** 2,000 threads: far past any real merge request, and a bound on what one post can read. */
const MAX_PAGES = 20;

class GitLabForge implements Forge {
    readonly sha: string;
    readonly rest = "the review job's report (its artifact)";
    private readonly base: string;
    /** The user the token belongs to. */
    private me: number | undefined;
    private threads: any[] | undefined;
    private pushed: Promise<Version | undefined> | undefined;

    constructor(private readonly target: GitLabTarget, private readonly fetchImpl: Fetch) {
        const refused = forgeApiOfflineRefusal(target.apiUrl);
        if (refused) throw new Error(refused);
        this.sha = target.sha;
        this.base = `${target.apiUrl.replace(/\/$/, '')}/projects/${encodeURIComponent(target.project)}`;
    }

    ours = (comment: any): boolean => this.me !== undefined && comment?.author?.id === this.me;

    async comments(): Promise<LineComment[]> {
        const threads = await this.discussions();
        const comments: LineComment[] = [];
        for (const thread of threads) {
            const [first, ...replies] = thread.notes.filter((note: any) => !note.system);
            if (!first?.position) continue; // not on a line
            const line = first.position.new_line ?? null;
            const gone = this.ours(first) && /<!-- rigour:source:reviewer/.test(first.body) && await this.lineGone(first.position);
            comments.push({ ...first, path: first.position.new_path, line: gone ? null : line, original_line: line });
            for (const reply of replies) comments.push({ ...reply, in_reply_to_id: first.id });
        }
        return comments;
    }

    async inline(findings: ReportFinding[]): Promise<number> {
        const version = findings.length ? await this.version() : undefined;
        if (!version) return 0;
        let posted = 0;
        for (const f of findings) {
            const at = position(version, f.file, (f.anchor_line ?? f.line)!);
            if (at && (await this.call('POST', `${this.mr}/discussions`, { body: withoutQuickActions(commentBody(f, false)), position: at })).ok) posted++;
        }
        return posted;
    }

    async conversations(): Promise<Map<number, { id: string; resolved: boolean }>> {
        return new Map((await this.discussions()).map(thread => [thread.notes[0].id, { id: String(thread.id), resolved: !!thread.notes[0].resolved }]));
    }

    async close(conversation: string): Promise<boolean> {
        return (await this.call('PUT', `${this.mr}/discussions/${conversation}`, { resolved: true })).ok;
    }

    async answer(comment: number, body: string): Promise<boolean> {
        const conversation = (await this.conversations()).get(comment);
        return !!conversation && (await this.call('POST', `${this.mr}/discussions/${conversation.id}/notes`, { body: withoutQuickActions(body) })).ok;
    }

    async edit(comment: number, body: string): Promise<boolean> {
        return (await this.call('PUT', `${this.mr}/notes/${comment}`, { body: withoutQuickActions(body) })).ok;
    }

    async summary(body: string): Promise<boolean> {
        const existing = (await this.discussions()).map(thread => thread.notes[0]).find(note => this.ours(note) && !note.position && String(note.body).includes(SUMMARY_MARKER));
        return existing ? this.edit(existing.id, body) : (await this.call('POST', `${this.mr}/notes`, { body: withoutQuickActions(body) })).ok;
    }

    /** The summary names files and lines; GitLab links the change itself. */
    links(_report: ReviewReport): string {
        return '';
    }

    private get mr(): string {
        return `/merge_requests/${this.target.mr}`;
    }

    /** Every thread and note on the merge request, read once: what this run adds is never looked for. */
    private async discussions(): Promise<any[]> {
        if (this.threads) return this.threads;
        const user = await this.fetchImpl(`${this.target.apiUrl.replace(/\/$/, '')}/user`, { headers: this.headers() });
        if (!user.ok) throw new Error(`GitLab refused RIGOUR_GITLAB_TOKEN (HTTP ${user.status}): it needs the api scope, and may have expired.`);
        this.me = (await user.json()).id;
        const all: any[] = [];
        for (let page = 1; page <= MAX_PAGES; page++) {
            const read = await this.call('GET', `${this.mr}/discussions?per_page=${PAGE_SIZE}&page=${page}`);
            if (!read.ok) throw new Error(`GitLab ${this.mr}/discussions: HTTP ${read.status}`);
            const threads = Array.isArray(read.json) ? read.json : [];
            all.push(...threads.filter(thread => thread?.notes?.length));
            if (threads.length < PAGE_SIZE) break;
        }
        return this.threads = all;
    }

    /** The push the review read, with its diff; undefined when a newer one replaced it before GitLab kept it. */
    private version(): Promise<Version | undefined> {
        return this.pushed ??= (async () => {
            const versions = await this.call('GET', `${this.mr}/versions?per_page=${PAGE_SIZE}`);
            const mine = Array.isArray(versions.json) ? versions.json.find((v: Version) => v.head_commit_sha === this.sha) : undefined;
            if (!mine) return undefined;
            const whole = await this.call('GET', `${this.mr}/versions/${mine.id}`);
            return whole.ok ? whole.json : undefined;
        })();
    }

    /** Whether the line a thread was posted on is no longer in its file. Shown, never assumed: an unread file says no. */
    private async lineGone(at: { head_sha?: string; new_path?: string; new_line?: number | null }): Promise<boolean> {
        if (!at.head_sha || !at.new_path || !at.new_line || at.head_sha === this.sha) return false;
        const [then, now] = await Promise.all([this.file(at.new_path, at.head_sha), this.file(at.new_path, this.sha)]);
        const line = then.text?.split('\n')[at.new_line - 1]?.trim();
        if (!line) return false;
        return now.missing || (now.text !== undefined && !now.text.split('\n').some(l => l.trim() === line));
    }

    private async file(file: string, ref: string): Promise<{ text?: string; missing: boolean }> {
        const response = await this.fetchImpl(`${this.base}/repository/files/${encodeURIComponent(file)}/raw?ref=${encodeURIComponent(ref)}`, { headers: this.headers() });
        return { missing: response.status === 404, ...(response.ok ? { text: await response.text() } : {}) };
    }

    private async call(method: string, path: string, body?: unknown): Promise<{ ok: boolean; status: number; json: any }> {
        const response = await this.fetchImpl(`${this.base}${path}`, { method, headers: this.headers(), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
        const json = response.ok ? await response.json().catch(() => ({})) : {};
        return { ok: response.ok, status: response.status, json };
    }

    private headers(): Record<string, string> {
        return { 'PRIVATE-TOKEN': this.target.token, 'Content-Type': 'application/json' };
    }
}

/**
 * Where a line sits in the merge request's diff. GitLab takes an added line by its new number and an unchanged one by
 * both; a line the diff does not show has no place, and stays in the summary. A diff GitLab leaves out as too large
 * says nothing either way, so the line is offered as an added one.
 */
function position(version: Version, file: string, line: number): Record<string, unknown> | undefined {
    const changed = version.diffs?.find(d => d.new_path === file);
    if (!changed) return undefined;
    const old = changed.diff ? oldLineOf(changed.diff, line) : 'added';
    if (old === undefined) return undefined;
    return {
        position_type: 'text', base_sha: version.base_commit_sha, start_sha: version.start_commit_sha, head_sha: version.head_commit_sha,
        old_path: changed.old_path, new_path: changed.new_path, new_line: line, ...(old === 'added' ? {} : { old_line: old }),
    };
}

/** An unchanged line's number before the change, `added` for one the change adds, undefined for one the diff leaves out. */
function oldLineOf(diff: string, line: number): number | 'added' | undefined {
    let before = 0;
    let after = 0;
    for (const text of diff.split('\n')) {
        const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
        if (hunk) {
            before = Number(hunk[1]);
            after = Number(hunk[2]);
        } else if (text.startsWith('+')) {
            if (after++ === line) return 'added';
        } else if (text.startsWith('-')) {
            before++;
        } else if (text.startsWith(' ')) {
            if (after === line) return before;
            before++;
            after++;
        }
    }
    return undefined;
}

/**
 * GitLab runs a line that starts with `/` as a command by the comment's author (`/merge`, `/approve`), and much of a
 * comment is not Rigour's own words. A zero-width joiner before the slash reads the same and runs nothing. Code blocks
 * too: GitLab does not document that it skips them.
 */
function withoutQuickActions(text: string): string {
    return text.replace(/^([^\S\r\n]*)\/(?=[A-Za-z])/gm, '$1\u200d/');
}
