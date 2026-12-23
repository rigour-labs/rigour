import fs from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConfigSchema } from '../../types/index.js';
import { runReviewer, type Exec } from '../reviewer.js';
import { installFakeJudges, makeRepo, type FakeJudges } from './__tests__/judge-fakes.js';
import { dismissReviewerFinding } from './context.js';
import { defaultExec } from './exec.js';
import { recordLines } from './record.js';
import type { OpenItem } from './verdict.js';

/** Whole reviews by a panel of two, through the reviewer: what the judges are asked, and what a grouped finding looks like. */
let repo: string;
let judges: FakeJudges;
beforeEach(() => {
    judges = installFakeJudges();
    repo = makeRepo({}, { 'src/key.ts': 'export const eventKey = row => row.id + row.updated_at;\n', 'src/send.ts': "import { eventKey } from './key';\nexport const due = row => !seen(eventKey(row));\n" });
});
afterEach(() => {
    judges.remove();
    fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const EMPTY = { prior_points: [], redundant: [], reads: [], scans: [], merge_impact: [], findings: [], carried: [], resolved_previous: [] };
const WRITER = { class: 'correctness', file: 'src/key.ts', line: 1, issue: '`eventKey` changes when a user edits the row', input: 'an edit', consequence: 'the row is a new event', quote: 'row.id + row.updated_at' };
const READER = { class: 'correctness', file: 'src/send.ts', line: 2, issue: 'the dedupe on `eventKey` misses an edited row', input: 'an edit', consequence: 'the customer gets the mail twice', quote: '!seen(eventKey(row))' };
const CAUSE = { evidence: 'src/key.ts:1 updated_at is in the key', quote: WRITER.quote };

type Asked = OpenItem & { may_share_cause_with?: OpenItem[] };
/** claude raises `first` and codex `second`; asked about the other's, each confirms it and adds what `more` says. */
async function review(first: object, second: object, more: (item: Asked, judge: string) => object, options: { force?: boolean; dismissals?: boolean } = {}) {
    const prompts: string[] = [];
    const exec: Exec = async (command, args, opts) => {
        const judge = ['claude', 'codex'].find(name => path.basename(command).startsWith(name));
        if (!judge || args[0] === '--version') return defaultExec(command, args, opts);
        const prompt = args.find(a => a.includes('Your final message must be ONLY this JSON'))!;
        prompts.push(prompt);
        const items: Asked[] | undefined = prompt.includes('The other\nreviewer raised') ? JSON.parse(/Items:\n(\[[\s\S]*?\n\])/.exec(prompt)![1]) : undefined;
        const answer = JSON.stringify(items ? { answers: items.map(i => ({ id: i.id, call: 'confirm', evidence: `${i.file}:${i.line} it does`, quote: i.quote, ...more(i, judge) })) } : { ...EMPTY, findings: [judge === 'claude' ? first : second] });
        return { exitCode: 0, stderr: '', stdout: judge === 'claude' ? JSON.stringify({ type: 'result', result: answer, total_cost_usd: 0.01 }) : JSON.stringify({ type: 'item.completed', item: { text: answer } }) };
    };
    const config = ConfigSchema.parse({ version: 1, review: { coverage: false, reviewer: { enabled: true, reviewers: ['claude', 'codex'], mode: 'full', panel: 'on', dismissals: !!options.dismissals } } });
    return { result: await runReviewer(repo, 'main', config, exec, () => undefined, { blind: true, force: !!options.force }), prompts };
}
const sameCause = (item: Asked) => ({ same_cause: (item.may_share_cause_with ?? []).map(o => ({ id: o.id, ...CAUSE })) });

describe('a panel on one bug seen from two files', () => {
    it('blocks once, with the other finding on it, in the result, the record and the pull request summary, and asks each judge once', async () => {
        const { result, prompts } = await review(WRITER, READER, sameCause);
        expect(prompts).toHaveLength(4); // two reviews and the two cross-examinations that ran before
        expect(result.items).toMatchObject([{ issue: WRITER.issue, reviewer: 'claude+codex', locations: [{ file: 'src/send.ts', line: 2, issue: READER.issue }] }]);
        expect([result.disputed, result.dropped, result.notes]).toEqual([[], [], []]);
        expect(result.record?.verified.blocking).toEqual(result.items);
        expect(recordLines(result.record!)).toContain(`- **Blocking** \`src/key.ts:1\` ${WRITER.issue} (also \`src/send.ts:2\` ${READER.issue})`);
        const again = await review(WRITER, READER, sameCause);
        expect(again.prompts).toEqual([]);
        expect(again.result.items).toEqual(result.items);
    }, 30_000);

    it('is two findings when a quoted cause is not in the checkout', async () => {
        const { result } = await review(WRITER, READER, (item, judge) => (judge === 'codex' ? { same_cause: item.may_share_cause_with!.map(o => ({ id: o.id, ...CAUSE, quote: 'row.id + row.version' })) } : sameCause(item)));
        expect(result.items.map(i => i.issue)).toEqual([WRITER.issue, READER.issue]);
    }, 30_000);

    it('dismissed as shown, none of it blocks the next review, whether the judges group it again or not', async () => {
        const { result } = await review(WRITER, READER, sameCause, { dismissals: true });
        expect((await dismissReviewerFinding(repo, result.items[0].id, 'rows are never edited', true)).item?.id).toBe(result.items[0].id);
        for (const more of [sameCause, () => ({})]) expect((await review(WRITER, READER, more, { force: true, dismissals: true })).result.items).toEqual([]);
    }, 30_000);
});

describe('a panel on code the change did not touch', () => {
    it('blocks nothing there however many judges agree, keeps it as a note, and still blocks on the change', async () => {
        const old = { class: 'correctness', file: 'a.ts', line: 1, issue: '`a` is never read', input: 'any', consequence: 'dead code', quote: 'export const a = 1' };
        const both = await review(old, old, () => ({}));
        expect([both.result.items, both.result.disputed, both.result.dropped]).toEqual([[], [], []]);
        expect(both.result.notes).toMatchObject([{ file: 'a.ts', evidence: expect.stringContaining('did not touch') }]);
        expect(both.prompts).toHaveLength(2); // nothing to cross-examine, so nobody is asked
        const mixed = await review(old, READER, () => ({}), { force: true });
        expect(mixed.result.items.map(i => i.issue)).toEqual([READER.issue]);
    }, 30_000);
});

describe('a panel on two bugs of one line', () => {
    it('shows both, in one class or not', async () => {
        const other = { ...WRITER, issue: 'two rows with no id share a key', input: 'a draft row', consequence: 'one of them is never sent' };
        for (const second of [other, { ...other, class: 'security' }]) {
            const { result, prompts } = await review(WRITER, second, () => ({}), { force: true });
            expect(prompts).toHaveLength(4);
            expect(result.items.map(i => [i.issue, i.reviewer]).sort()).toEqual([[WRITER.issue, 'claude'], [other.issue, 'codex']].sort());
        }
    }, 30_000);
});
