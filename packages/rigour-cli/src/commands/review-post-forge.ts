/**
 * Where `rigour review-post` posts. What to post, what was posted before and what is gone is the same everywhere
 * (review-post.ts, review-post-threads.ts); a forge is only how to read and write it there.
 */
import { commentBody, DEFAULT_BOT_LOGIN, GitHub, type Fetch, type PostTarget, type ReportFinding, type ReviewReport } from './review-post.js';
import { revisionLinks, SUMMARY_MARKER } from './review-post-summary.js';

/** A comment on a line, in GitHub's words: `line` is null once the lines it was posted on are gone from the change. */
export interface LineComment {
    id: number;
    in_reply_to_id?: number;
    user?: { login?: string };
    body?: string;
    path?: string;
    line?: number | null;
    original_line?: number | null;
}

export interface Forge {
    /** The commit the review read. */
    readonly sha: string;
    /** Where its job keeps the findings that got no comment, as the summary says it. */
    readonly rest: string;
    /** Whether Rigour's own account wrote it: anyone can write a hidden marker. */
    ours(comment: any): boolean;
    comments(): Promise<LineComment[]>;
    /** Posts each on its line, and says how many went out; one on a line outside the change is left to the summary. */
    inline(findings: ReportFinding[]): Promise<number>;
    /** Each conversation by its first comment; one that could not be read is left out. */
    conversations(): Promise<Map<number, { id: string; resolved: boolean }>>;
    close(conversation: string): Promise<boolean>;
    /** Replies in the conversation this comment started. */
    answer(comment: number, body: string): Promise<boolean>;
    edit(comment: number, body: string): Promise<boolean>;
    /** Writes the one summary comment, over the last one when there is one. */
    summary(body: string): Promise<boolean>;
    /** Links to the revisions the summary names, or nothing. */
    links(report: ReviewReport): string;
}

const THREADS = `query($owner: String!, $name: String!, $pr: Int!, $after: String) {
  repository(owner: $owner, name: $name) { pullRequest(number: $pr) { reviewThreads(first: 100, after: $after) {
    pageInfo { hasNextPage endCursor }
    nodes { id isResolved comments(first: 1) { nodes { databaseId } } }
  } } }
}`;
const CLOSE = 'mutation($id: ID!) { resolveReviewThread(input: { threadId: $id }) { thread { isResolved } } }';
/** 2,000 threads, as for comments. */
const MAX_PAGES = 20;

export class GitHubForge implements Forge {
    readonly sha: string;
    readonly rest = 'the job summary';
    private readonly api: GitHub;

    constructor(private readonly target: PostTarget, fetchImpl: Fetch) {
        this.api = new GitHub(target, fetchImpl);
        this.sha = target.sha;
    }

    ours = (comment: any): boolean => comment?.user?.login === (this.target.botLogin || DEFAULT_BOT_LOGIN);

    comments(): Promise<LineComment[]> {
        return this.api.list(`/pulls/${this.target.pr}/comments`);
    }

    /**
     * The comments as one review, so they notify once. GitHub refuses the whole review when one line is outside the diff
     * (a finding inside a changed function can be): then each goes alone, and only that one is lost to the summary.
     */
    async inline(findings: ReportFinding[]): Promise<number> {
        if (!findings.length) return 0;
        const { pr, sha } = this.target;
        const comments = findings.map(f => ({ path: f.file, line: f.anchor_line ?? f.line, side: 'RIGHT', body: commentBody(f) }));
        if (await this.api.send('POST', `/pulls/${pr}/reviews`, { commit_id: sha, event: 'COMMENT', comments })) return comments.length;
        if (comments.length === 1) return 0;
        let posted = 0;
        for (const comment of comments) if (await this.api.send('POST', `/pulls/${pr}/comments`, { commit_id: sha, ...comment })) posted++;
        return posted;
    }

    async conversations(): Promise<Map<number, { id: string; resolved: boolean }>> {
        const found = new Map<number, { id: string; resolved: boolean }>();
        const [owner, name] = this.target.repo.split('/');
        let after: string | null = null;
        for (let page = 0; page < MAX_PAGES; page++) {
            const threads: any = (await this.api.graphql(THREADS, { owner, name, pr: this.target.pr, after }))?.repository?.pullRequest?.reviewThreads;
            for (const node of threads?.nodes ?? []) {
                const first = node?.comments?.nodes?.[0]?.databaseId;
                if (first) found.set(first, { id: node.id, resolved: !!node.isResolved });
            }
            if (!threads?.pageInfo?.hasNextPage) break;
            after = threads.pageInfo.endCursor;
        }
        return found;
    }

    async close(conversation: string): Promise<boolean> {
        return (await this.api.graphql(CLOSE, { id: conversation }))?.resolveReviewThread?.thread?.isResolved === true;
    }

    answer(comment: number, body: string): Promise<boolean> {
        return this.api.send('POST', `/pulls/${this.target.pr}/comments/${comment}/replies`, { body });
    }

    edit(comment: number, body: string): Promise<boolean> {
        return this.api.send('PATCH', `/pulls/comments/${comment}`, { body });
    }

    async summary(body: string): Promise<boolean> {
        const existing = (await this.api.list(`/issues/${this.target.pr}/comments`)).find(c => this.ours(c) && typeof c.body === 'string' && c.body.includes(SUMMARY_MARKER));
        return existing
            ? this.api.send('PATCH', `/issues/comments/${existing.id}`, { body })
            : this.api.send('POST', `/issues/${this.target.pr}/comments`, { body });
    }

    links(report: ReviewReport): string {
        return revisionLinks(report, this.target.repo);
    }
}
