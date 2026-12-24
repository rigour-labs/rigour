import { describe, expect, it } from 'vitest';
import { lessonState, type LessonEvidence, type ReviewLesson } from '../review-learning/lessons.js';
import { asksOf, repeatedAsks, type Ask } from './repeated-asks.js';

const ask = (text: string, pr: number, author = 'dana', extra: Partial<Ask> = {}): Ask => ({ text, pr, author, comment: `c${pr}-${author}`, source: 'review', at: `2026-01-${String(pr).padStart(2, '0')}`, ...extra });
const same = (a: string, b: string) => repeatedAsks([ask(a, 1), ask(b, 2)]).length === 1;

describe('what people keep asking for', () => {
    it('counts from the second pull request, with who asked and where', () => {
        const asks = [
            ask('Please use the design system `Button` here instead of a raw button element', 4, 'dana', { file: 'src/ui/cart/Cart.tsx' }),
            ask('Use `Button` from the design system, not a raw button element.', 9, 'lee', { file: 'src/ui/order/Order.tsx' }),
        ];
        expect(repeatedAsks(asks.slice(0, 1))).toEqual([]);
        const [habit] = repeatedAsks([...asks].reverse());
        expect(habit).toMatchObject({
            source: 'reviews', scope: 'src/ui/**/*',
            text: 'Please use the design system `Button` here instead of a raw button element.',
            question: '2 people asked for this in 2 pull requests: "Please use the design system `Button` here instead of a raw button element." Is that how your team wants it?',
            evidence: { times: 2, people: 2, asks: [{ pr: 4, author: 'dana', comment: 'c4-dana' }, { pr: 9, author: 'lee' }] },
        });
        expect(repeatedAsks([...asks, ask('Use the design system `Button`, not the raw button element', 12, 'kim')])[0].key).toBe(habit.key);
    });

    it('two people on one pull request count; one person twice on it, or an ask from nowhere known, does not', () => {
        const text = 'Bound the retry window at both ends of the range';
        expect(repeatedAsks([ask(text, 3, 'dana'), ask(text, 3, 'lee')])[0].question).toContain('2 people asked for this once each');
        expect(repeatedAsks([ask(text, 3), ask(text, 3, 'dana', { comment: 'other' })])).toEqual([]);
        expect(repeatedAsks([ask(text, 0), ask(text, 0, 'dana', { comment: 'other' })])).toEqual([]);
        expect(repeatedAsks([ask(text, 0, 'dana', { session: 'a' }), ask(text, 0, 'dana', { session: 'b' })])[0].question).toContain('dana asked for this in 2 sessions');
    });

    it('is one ask only when it is about the same thing', () => {
        expect(same('Filter by tenant in the query itself, not after loading every row', 'Filter the rows by tenant in the query, not after loading them')).toBe(true);
        expect(same('Please avoid nested ternaries, they are hard to read', "Don't nest ternaries, nested ternaries are hard to read")).toBe(true);
        expect(same('Validate `pageSize` before the query runs', 'Validate `sortBy` before the query runs')).toBe(false);
        expect(same('Add an index on the orders table for this query', 'Add a test for the orders table query')).toBe(false);
        expect(same('Rename this function to say what it returns', 'Move this function to the utils folder')).toBe(false);
        expect(same('Use `loadOrders` here', 'Use `loadOrders` with a page size, the default loads everything')).toBe(false);
    });

    it('never joins an ask with its opposite', () => {
        expect(same('Use `getServerSession` in route handlers for the session', "Don't use `getServerSession` in route handlers for the session")).toBe(false);
        expect(same('Mock the database client in these unit tests', 'Never mock the database client in these unit tests')).toBe(false);
    });

    it('leaves out praise, status and what a person already decided', () => {
        expect(same('Looks great, thanks for the clean refactor', 'Looks great, thanks for the clean refactor')).toBe(false);
        const asks = [ask('Bound the retry window at both ends of the range', 1), ask('Bound the retry window at both ends of the range', 2)];
        expect(repeatedAsks(asks, ['Bound every retry window at both ends of the range.'])).toEqual([]);
        expect(repeatedAsks(asks, ['Bound every upload by its size.'])).toHaveLength(1);
    });

    it('a correction repeats when the same thing was swapped for the same thing', () => {
        const fix = (file: string, from: string, to: string, session: string): Ask => ({ source: 'correction', author: 'dana', session, file, text: `In ${file}, a person changed what the agent wrote:\n import x from 'x';\n-    ${from}\n+    ${to}` });
        const [habit] = repeatedAsks([fix('src/a.ts', "console.log('saved', id);", "logger.info('saved', { id });", 's1'), fix('src/b.ts', "console.log(`done ${n}`);", "logger.info('done', { n });", 's2')]);
        expect(habit).toMatchObject({ source: 'corrections', text: 'Write `logger.info`, not `console.log`.', scope: 'src/**/*', question: 'dana corrected this in 2 sessions: "Write `logger.info`, not `console.log`." Is that how your team wants it?' });
        const twoWays = repeatedAsks([["logger.info('a');", 's1'], ["logger.info('b');", 's2'], ["metrics.count('a');", 's3'], ["metrics.count('b');", 's4']].map(([to, session]) => fix('src/a.ts', `console.log('${session}');`, to, session)));
        expect(new Set(twoWays.map(h => h.about)).size).toBe(2); // two answers to one thing are two habits, and neither hides the other
        expect(repeatedAsks([fix('src/a.ts', "console.log('a');", "logger.info('a');", 's1'), fix('src/b.ts', "console.log('b');", "metrics.count('b');", 's2')])).toEqual([]);
        expect(repeatedAsks([fix('src/a.ts', 'const a = data;', 'const b = data;', 's1'), fix('src/b.ts', 'const a = rows;', 'const b = rows;', 's2')])).toEqual([]);
    });
});

describe('the asks in the stored lessons', () => {
    const lesson = (id: string, text: string, evidence: LessonEvidence[]): ReviewLesson => {
        const l: ReviewLesson = { id, text, file: 'src/a.ts', symbols: [], state: 'candidate', evidence, createdAt: '', updatedAt: '' };
        return { ...l, ...lessonState(l) };
    };
    const point = (pr: number, text: string, extra: Partial<LessonEvidence> = {}): LessonEvidence => ({ kind: 'point', pr, comment: `c${pr}`, author: 'dana', text, postedAt: `2026-01-0${pr}T00:00:00Z`, ...extra });

    it("are each person's own words, without review bots, and with what is decided apart", () => {
        const { asks, settled } = asksOf([
            lesson('open', 'Bound the window.', [point(1, 'Bound the retry window'), point(2, 'Bound the retry window too', { said: 'please bound this' }), point(3, 'Bound it', { source: 'bot' })]),
            lesson('kept', 'Filter in the query.', [point(4, 'Filter in the query'), { kind: 'accepted', pr: 4, comment: 'd', author: 'lead' }]),
            lesson('no', 'Wrap it twice.', [point(5, 'Wrap it twice'), { kind: 'rejected', pr: 5, comment: 'd', author: 'lead' }]),
            lesson('none', 'Is this final?', [point(6, 'Is this final?'), { kind: 'norule', pr: 6, comment: 'n', author: '' }]),
            lesson('edit', 'In src/a.ts, a person changed…', [{ kind: 'correction', pr: 0, comment: 'edit-1', author: 'dana', text: '-a.b\n+c.d', at: '2026-01-07T10:00:00Z' }]),
        ]);
        expect(asks.map(a => [a.text, a.source, a.pr ?? a.session])).toEqual([['Bound the retry window', 'review', 1], ['please bound this', 'review', 2], ['-a.b\n+c.d', 'correction', '2026-01-07']]);
        expect(settled).toEqual(['Filter in the query.', 'Wrap it twice.']);
    });
});
