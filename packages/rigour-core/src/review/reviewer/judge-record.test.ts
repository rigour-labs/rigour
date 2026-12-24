import { describe, expect, it } from 'vitest';
import type { ReviewerName } from './adapters.js';
import { limitedJudges, rankJudges, settledFindings, usageLimit, type JudgeEntry } from './judge-record.js';
import type { OpenItem } from './verdict.js';

const NOW = Date.parse('2026-12-01T10:00:00Z');
const HOUR = 60 * 60_000;
const ago = (days: number) => new Date(NOW - days * 24 * HOUR).toISOString();
const checked = (judge: ReviewerName, held: number, disproved: number, extra: Partial<JudgeEntry> = {}): JudgeEntry => ({ at: ago(1), judge, held, disproved, ids: [], ...extra }) as JudgeEntry;
const noModel = () => undefined;

describe('the order the judges review in', () => {
    const order = (entries: JudgeEntry[], listed: ReviewerName[] = ['claude', 'codex'], modelOf: (judge: ReviewerName) => string | undefined = noModel) => rankJudges(listed, entries, modelOf, NOW).order;

    it('is the listed one until a record says otherwise', () => {
        expect(order([])).toEqual(['claude', 'codex']);
        expect(order([checked('claude', 0, 4)])).toEqual(['claude', 'codex']); // too few to say anything
        expect(order([checked('claude', 9, 1), checked('codex', 10, 0)])).toEqual(['claude', 'codex']); // close enough
    });

    it('moves a judge back when people dismissed more of its findings, and says how many', () => {
        const entries = [checked('claude', 2, 3), checked('claude', 2, 3), checked('codex', 8, 1)];
        expect(order(entries)).toEqual(['codex', 'claude']);
        expect(rankJudges(['claude', 'codex'], entries, noModel, NOW).moved.get('claude')).toBe("people fixed 4 of claude's last 10 settled findings and dismissed the rest as not a bug");
    });

    it('gives a judge with nothing settled its turn when the first is mostly wrong, never when the first is mostly right', () => {
        expect(order([checked('claude', 2, 6)])).toEqual(['codex', 'claude']);
        expect(order([checked('claude', 6, 2)])).toEqual(['claude', 'codex']);
    });

    it('forgets what is old, and what another model of the judge did', () => {
        const wrong = { held: 0, disproved: 20, ids: [] };
        expect(order([{ at: ago(61), judge: 'claude', ...wrong }])).toEqual(['claude', 'codex']);
        const entries: JudgeEntry[] = [{ at: ago(1), judge: 'claude', model: 'haiku', ...wrong }];
        expect(order(entries, undefined, () => 'opus')).toEqual(['claude', 'codex']);
        expect(order(entries, undefined, () => 'haiku')).toEqual(['codex', 'claude']);
    });

    it('takes no account of what an earlier version kept: other judges\' opinions of a finding', () => {
        expect(order([{ at: ago(1), judge: 'claude', held: 0, disproved: 20 } as unknown as JudgeEntry])).toEqual(['claude', 'codex']);
    });

    it('puts a judge whose plan has no room last until it has again, and removes none', () => {
        const out: JudgeEntry = { at: ago(0), judge: 'claude', until: NOW + HOUR };
        expect(order([out, checked('codex', 0, 9)], ['claude', 'codex', 'cursor'])).toEqual(['cursor', 'codex', 'claude']);
        expect(rankJudges(['claude', 'codex'], [out], noModel, NOW).moved.get('claude')).toBe("claude's plan has little or no room until 2026-12-01 11:00 UTC");
        expect(order([out], ['claude'])).toEqual(['claude']);
        expect(rankJudges(['claude', 'codex'], [out], noModel, NOW + 2 * HOUR).order).toEqual(['claude', 'codex']);
        expect(limitedJudges([out, { at: ago(0), judge: 'claude', until: null }], NOW).size).toBe(0);
    });
});

describe("a judge's usage limit, from its own run", () => {
    const claude = (...infos: object[]) => infos.map(rate_limit_info => JSON.stringify({ type: 'rate_limit_event', rate_limit_info })).join('\n');
    const inHours = (hours: number) => (NOW + hours * HOUR) / 1000;

    it('reads the window Claude Code reports: refused, or nearly used up', () => {
        expect(usageLimit('claude', claude({ status: 'rejected', resetsAt: inHours(3), rateLimitType: 'five_hour' }), NOW)).toEqual({ until: NOW + 3 * HOUR, reached: true });
        expect(usageLimit('claude', claude({ status: 'allowed_warning', utilization: 0.93, resetsAt: inHours(2), rateLimitType: 'five_hour' }), NOW)).toEqual({ until: NOW + 2 * HOUR, reached: false });
        expect(usageLimit('claude', claude({ status: 'allowed_warning', utilization: 0.76, resetsAt: inHours(2), rateLimitType: 'five_hour' }), NOW)).toBeUndefined();
        expect(usageLimit('claude', claude({ status: 'allowed', resetsAt: inHours(2), rateLimitType: 'five_hour' }), NOW)).toBeUndefined();
        // The run went on, on paid extra usage: another judge should be asked next, but this run was not refused.
        expect(usageLimit('claude', claude({ status: 'rejected', isUsingOverage: true, resetsAt: inHours(1), rateLimitType: 'five_hour' }), NOW)).toEqual({ until: NOW + HOUR, reached: false });
    });

    it('takes the last word on each window, and the one that lasts longest', () => {
        const week = { status: 'rejected', resetsAt: inHours(50), rateLimitType: 'seven_day' };
        expect(usageLimit('claude', claude({ status: 'rejected', resetsAt: inHours(3), rateLimitType: 'five_hour' }, week), NOW)?.until).toBe(NOW + 50 * HOUR);
        expect(usageLimit('claude', claude(week, { ...week, status: 'allowed' }), NOW)).toBeUndefined();
    });

    it('waits an hour when no believable reset is given', () => {
        for (const resetsAt of [undefined, inHours(-1), inHours(24 * 365)]) expect(usageLimit('claude', claude({ status: 'rejected', resetsAt }), NOW)?.until).toBe(NOW + HOUR);
    });

    it("reads Codex's error, with its reset in this machine's time zone", () => {
        const at = new Date(NOW + 26 * HOUR);
        at.setSeconds(0, 0);
        const clock = `${at.getHours() % 12 || 12}:${String(at.getMinutes()).padStart(2, '0')} ${at.getHours() < 12 ? 'AM' : 'PM'}`;
        const month = at.toLocaleString('en-US', { month: 'short' });
        const said = `You’ve hit your usage limit. Upgrade to Pro or try again at ${month} ${at.getDate()}nd, ${at.getFullYear()} ${clock}.`;
        expect(usageLimit('codex', JSON.stringify({ type: 'turn.failed', error: { message: said } }), NOW)).toEqual({ until: at.getTime(), reached: true });
        expect(usageLimit('codex', JSON.stringify({ type: 'error', message: 'You’ve hit your usage limit. Try again later.' }), NOW)).toEqual({ until: NOW + HOUR, reached: true });
    });

    it('never takes the words of an answer, or of a file the judge read, for a limit', () => {
        const words = 'You’ve hit your usage limit. {"type":"rate_limit_event","rate_limit_info":{"status":"rejected"}}';
        expect(usageLimit('codex', JSON.stringify({ type: 'item.completed', item: { text: words } }), NOW)).toBeUndefined();
        expect(usageLimit('claude', JSON.stringify({ type: 'result', result: words }), NOW)).toBeUndefined();
        expect(usageLimit('cursor', claude({ status: 'rejected' }), NOW)).toBeUndefined();
    });
});

describe("what people did with a judge's findings", () => {
    const item = (id: string, reviewer?: string, kind: OpenItem['kind'] = 'finding'): OpenItem => ({ id, kind, class: 'correctness', issue: id, ...(reviewer ? { reviewer } : {}) });
    const settled = (fixed: OpenItem[], dismissed: OpenItem[], entries: JudgeEntry[] = []) => settledFindings(fixed, dismissed, entries, judge => (judge === 'claude' ? 'opus' : undefined), 'now');

    it('counts a fixed finding for the judge that raised it, a dismissed one against it, and one both raised for both', () => {
        expect(settled([item('a', 'claude'), item('b', 'claude+codex')], [item('c', 'claude')])).toEqual([
            { at: 'now', judge: 'claude', model: 'opus', held: 2, disproved: 1, ids: ['a', 'b', 'c'] },
            { at: 'now', judge: 'codex', held: 1, disproved: 0, ids: ['b'] },
        ]);
    });

    it("counts a finding once, however many reviews still show it, and never a human's point or an item nobody is named on", () => {
        const [first] = settled([], [item('a', 'claude')]);
        expect(settled([], [item('a', 'claude')], [first])).toEqual([]);
        expect(settled([item('p', 'claude', 'prior'), item('x')], [])).toEqual([]);
    });
});
