import { buildRecord } from '@rigour-labs/core';
import { describe, expect, it } from 'vitest';
import { commentBody, postReview, type ReportFinding, type ReviewReport } from './review-post.js';
import { summaryBody } from './review-post-summary.js';
import { withoutMentions } from './review-post-mentions.js';

const ZWJ = '‍';
const finding = (message: string, suggestion?: string, file = 'src/a.ts'): ReportFinding => ({
    id: 'f1', gate: 'deep-review', severity: 'high', provenance: 'deep', message, file, line: 3, ...(suggestion ? { suggestion } : {}),
});
/** Whether any @ (or its entity) before a name is left un-neutralised anywhere: code spans included, to be strict. */
const raw = (text: string) => /(?:@|&#0*64;|&#x0*40;|&commat;)[A-Za-z0-9]/i.test(text);

describe('model text in a pull request comment', () => {
    it('never notifies anyone a finding names: a zero-width joiner after each @ outside code', () => {
        const body = commentBody(finding('Ask @reviewer-a and @acme/security before merging.', 'Ping @dev-a, then **fix** it.'));
        expect(body).not.toMatch(/@[A-Za-z0-9]/);
        expect(body).toContain(`Ask @${ZWJ}reviewer-a and @${ZWJ}acme/security before merging.`);
        expect(body).toContain(`**Fix:** Ping @${ZWJ}dev-a, then **fix** it.`);
    });

    it('leaves code spans and fenced blocks exactly as written', () => {
        expect(withoutMentions('Use `@Injectable()` here, not @dev-a.')).toBe(`Use \`@Injectable()\` here, not @${ZWJ}dev-a.`);
        expect(withoutMentions('``a ` @b``, then @c')).toBe(`\`\`a \` @b\`\`, then @${ZWJ}c`);
        const fenced = '@a\n```ts\n@Component({})\nclass A {}\n```\n~~~\n@x\n~~~\n@b';
        expect(withoutMentions(fenced)).toBe(`@${ZWJ}a\n\`\`\`ts\n@Component({})\nclass A {}\n\`\`\`\n~~~\n@x\n~~~\n@${ZWJ}b`);
    });

    it('reads code spans as CommonMark does: a closing run of another length or an escaped backtick closes nothing', () => {
        expect(withoutMentions('`@victim``')).toBe(`\`@${ZWJ}victim\`\``);
        expect(withoutMentions('``@victim`')).toBe(`\`\`@${ZWJ}victim\``);
        expect(withoutMentions('\\`@victim\\`')).toBe(`\\\`@${ZWJ}victim\\\``);
        expect(withoutMentions('a ` @dev-a')).toBe(`a \` @${ZWJ}dev-a`);
        // A backslash inside a span is literal, so the span still closes at the next backtick.
        expect(withoutMentions('`a\\` @b')).toBe(`\`a\\\` @${ZWJ}b`);
        // An unclosed fence runs to the end, as CommonMark reads it: nothing in it notifies.
        expect(withoutMentions('```\n@a')).toBe('```\n@a');
    });

    it('neutralises the @ written as an entity, outside code', () => {
        for (const text of ['&#64;victim', '&#064;victim', '&#x40;victim', '&#X40;victim', '&commat;victim']) {
            expect(withoutMentions(text), text).toBe(`@${ZWJ}victim`);
        }
        expect(withoutMentions('`&#64;victim`')).toBe('`&#64;victim`');
    });

    it('changes nothing else: markdown, a bare @, an @ before punctuation, and is idempotent', () => {
        const text = '**Bold** _it_ [link](https://example.com) @ alone, @. and @-';
        expect(withoutMentions(text)).toBe(text);
        expect(withoutMentions(withoutMentions('@dev-a'))).toBe(`@${ZWJ}dev-a`);
    });
});

describe('the summary comment', () => {
    const record = buildRecord({ head: 'abcdef0123456789', base: '0123456789abcdef', scope: 'full', verdict: { prior_points: [], redundant: [], reads: [], scans: [], merge_impact: [], findings: [], carried: [], resolved_previous: [] } as any,
        accounted: { open: [{ id: 'i1', kind: 'finding', class: 'correctness', file: 'src/job.ts', line: 2, issue: 'ask @dev-a, then &#64;dev-b' }], advisory: [], unverified: [], notes: [], resolved: [], answerInReply: [], disputed: [], dismissed: [] },
        judges: [{ reviewer: 'claude' }], lessonsServed: 0, humanReviews: 0 });
    const report: ReviewReport = {
        status: 'FAIL', failures: [], control_files_changed: ['.rigour/x@victim.json'],
        receipt: { functions: 1, reviewed: 0, changed_since_review: 0, low_risk: 0, set_aside: 0, not_covered: [{ file: 'src/@victim/a.ts', function: 'f', line: 1, changed_since_review: false, lesson: 'as @dev-c said' }] },
        reviewer: { record },
    };

    it('notifies nobody that a file name, a lesson or a review item from the pull request names', () => {
        const body = summaryBody(report, 0, 0, 0);
        expect(body).toContain(`ask @${ZWJ}dev-a, then @${ZWJ}dev-b`);
        expect(body.replace(/`[^`\n]*`/g, '')).not.toMatch(/@[A-Za-z0-9]/);
    });

    it('is posted with nobody named notified, inline or in the summary', async () => {
        const sent: string[] = [];
        const fetchImpl = async (_url: string, init?: any) => {
            const body = init?.body ? JSON.parse(init.body) : undefined;
            if (body?.body) sent.push(body.body);
            for (const c of body?.comments ?? []) sent.push(c.body);
            return { ok: true, status: 200, json: async () => (init?.method && init.method !== 'GET' ? {} : []), text: async () => '' };
        };
        await postReview({ ...report, failures: [finding('@dev-a, see `x``@dev-b`', undefined, 'src/a.ts')] }, { repo: 'acme/app', pr: 1, sha: 'a'.repeat(40), token: 't' }, 2, fetchImpl as any);
        expect(sent.length).toBe(2);
        for (const body of sent) expect(raw(body.replace(/`[^`\n]*`/g, '')), body).toBe(false);
    });
});
