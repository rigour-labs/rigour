/**
 * The coverage table behind a readiness verdict (readiness.ts): one row per thing the review verified, found failed
 * (it blocks), noted (found, never blocking) or did not verify, by category, from what the review, the receipt and
 * the model reviewer's record already hold. A row the review could not check says so: it is never counted as a pass.
 * A record written before a part of it existed reads that part as not verified.
 */
import type { RuleStatus } from '../rules/rule-check.js';
import type { ReadinessInput } from './readiness.js';
import { plural, reviewerMissing } from './readiness.js';
import { criteriaRows } from './readiness-product.js';
import type { ReviewRecord } from './reviewer/record.js';
import { unjudgedCount, unjudgedReasons } from '../gates/write-contract/unjudged.js';

export type CoverageState = 'verified' | 'failed' | 'noted' | 'not verified';

export const COVERAGE_CATEGORIES = ['checks', 'changed units', 'team rules', 'lessons', 'human review points', 'acceptance criteria'] as const;
export type CoverageCategory = typeof COVERAGE_CATEGORIES[number];

export interface CoverageRow {
    category: CoverageCategory;
    /** What the row is about: a check, a changed unit, a criterion, or a kind of item when `count` is set. */
    item: string;
    state: CoverageState;
    /** How many the row stands for, when it is a count rather than one named item. */
    count?: number;
    detail?: string;
}

const NOT_RECORDED = 'not in the stored record';

export function coverageRows(input: ReadinessInput): CoverageRow[] {
    if (!input.review.report) return [];
    const record = verdictRecord(input);
    const missing = reviewerMissing(input.reviewer, input.storedNotTrusted);
    return [
        ...checkRows(input),
        ...unitRows(input, record),
        ...writtenRuleRows(input, !!record),
        ...(record ? ruleRows(input, record) : [notChecked('team rules', 'team rules', missing)]),
        ...lessonRows(input, record, missing),
        ...(record ? pointRows(record) : [notChecked('human review points', 'human review points', missing)]),
        ...criteriaRows(input),
    ];
}

/** The reviewer's record, only when it gave a verdict. */
function verdictRecord({ reviewer }: ReadinessInput): ReviewRecord | undefined {
    return reviewer && !reviewerMissing(reviewer) ? reviewer.record : undefined;
}

function counted(category: CoverageCategory, item: string, state: CoverageState, count: number, detail?: string): CoverageRow[] {
    return count > 0 ? [{ category, item, state, count, ...(detail ? { detail } : {}) }] : [];
}

function notChecked(category: CoverageCategory, item: string, missing: string | undefined): CoverageRow {
    return { category, item, state: 'not verified', detail: `model review ${missing ?? 'gave no record'}` };
}

/**
 * Every check the run reached. A check fails only when a blocking finding came from it; one whose findings never block
 * is noted. When a blocking finding cannot be tied to a check, no failed check can be shown to be only notes. What a
 * check saw in the change and could not judge (the write contract's writes) is not verified, beside whatever else it
 * found; a check that did not apply (no migrations) is not verified either.
 */
function checkRows({ review }: ReadinessInput): CoverageRow[] {
    const summary = review.report?.summary ?? {};
    const unjudged = review.report?.unjudged ?? {};
    const inapplicable = review.report?.inapplicable ?? {};
    return Object.entries(summary).sort(([a], [b]) => a.localeCompare(b)).flatMap(([check, status]): CoverageRow[] => {
        const row = checkRow(check, status, review);
        if (inapplicable[check] && row.state === 'verified') return [{ ...row, state: 'not verified', detail: inapplicable[check] }];
        const abstained = unjudged[check] ?? [];
        if (abstained.length === 0) return [row];
        const notJudged: CoverageRow = { ...row, state: 'not verified', detail: `${unjudgedCount(abstained)} (${unjudgedReasons(abstained)})` };
        return row.state === 'verified' ? [notJudged] : [row, notJudged];
    });
}

function checkRow(check: string, status: string, review: ReadinessInput['review']): CoverageRow {
    const summary = review.report?.summary ?? {};
    const blocking = review.blockingByCheck;
    const untied = Object.entries(blocking).filter(([name]) => !(name in summary)).reduce((n, [, count]) => n + count, 0);
    const row = { category: 'checks' as const, item: check };
    if (check === 'verification-integrity' && review.testChanges?.incomplete.length) {
        return { ...row, state: status === 'NOTE' ? 'noted' : 'not verified', detail: 'incomplete test comparison' };
    }
    if (status === 'PASS') return { ...row, state: 'verified' };
    if (status === 'SKIP') return { ...row, state: 'not verified', detail: check === 'redundancy' && review.typedNotJudged ? review.typedNotJudged : 'not run' };
    // A check whose findings are notes until the team opts in to blocking (the write contract): never failed.
    if (status === 'NOTE') return { ...row, state: 'noted', detail: 'notes, not blocking' };
    if (status !== 'FAIL') return { ...row, state: 'not verified', detail: 'could not run' };
    if (blocking[check]) return { ...row, state: 'failed', detail: plural(blocking[check], 'blocking finding') };
    if (untied) return { ...row, state: 'failed', detail: 'a blocking finding could not be tied to its check' };
    return { ...row, state: 'noted', detail: 'notes only, never blocking' };
}

/** The changed functions: the model reviewer's coverage when it kept one, else the receipt of reviews before this one. */
function unitRows({ receipt }: ReadinessInput, record: ReviewRecord | undefined): CoverageRow[] {
    const coverage = record?.coverage;
    if (coverage) {
        return [
            ...counted('changed units', 'reviewed by the model', 'verified', coverage.accounted ?? 0),
            ...(coverage.not_reviewed ?? []).map((unit): CoverageRow => ({ category: 'changed units', item: unit, state: 'not verified', detail: 'not reviewed by the model' })),
            ...counted('changed units', 'not offered to the model', 'not verified', coverage.not_offered ?? 0, 'past the limit'),
        ];
    }
    if (!receipt) return [{ category: 'changed units', item: 'changed functions', state: 'not verified', detail: 'no review recorded' }];
    const lowRisk = receipt.functions - receipt.reviewed - receipt.notCovered.length;
    return [
        ...counted('changed units', 'reviewed before this', 'verified', receipt.reviewed),
        ...receipt.notCovered.map((gap): CoverageRow => ({ category: 'changed units', item: `${gap.file}:${gap.start} ${gap.function}`, state: 'not verified', detail: gap.changedSinceReview ? 'changed after its review' : 'risky, not reviewed' })),
        ...counted('changed units', 'low risk', 'not verified', lowRisk, 'not reviewed'),
    ];
}

/**
 * The rules checked without a model (rules/rule-check.ts). An agent's own answer is not verified: it wrote the change.
 * Where a model reviewer answered them all, only what these found stands beside its rows.
 */
function writtenRuleRows({ review }: ReadinessInput, judged: boolean): CoverageRow[] {
    const rules = review.rules ?? [];
    const count = (...states: RuleStatus['state'][]) => rules.filter(r => r.stops && states.includes(r.state)).length;
    return [
        ...counted('team rules', 'broken', 'failed', count('broken'), 'found by the rule check'),
        ...counted('team rules', 'broken, accepted by a person', 'noted', count('overridden')),
        ...(judged ? [] : [
            ...counted('team rules', 'no break found', 'verified', count('no-break-found'), 'what the rule bans is on no added line'),
            ...counted('team rules', 'answered by the agent', 'not verified', count('agent-says-kept', 'agent-says-not-applicable'), 'its own word, not a check'),
            ...counted('team rules', 'not checked', 'not verified', count('not-checked'), 'nothing has looked'),
        ]),
    ];
}

/** A broken rule the team wrote as a requirement blocks (an open item); one written as guidance is noted. */
function ruleRows({ reviewer }: ReadinessInput, record: ReviewRecord): CoverageRow[] {
    const rules = record.verified?.rules;
    if (!rules) return [{ category: 'team rules', item: 'team rules', state: 'not verified', detail: NOT_RECORDED }];
    const required = Math.min(rules.broken ?? 0, (reviewer?.items ?? []).filter(item => item.kind === 'rule').length);
    const answered = (rules.followed ?? 0) + (rules.broken ?? 0) + (rules.not_applicable ?? 0);
    return [
        ...counted('team rules', 'followed', 'verified', rules.followed ?? 0),
        ...counted('team rules', 'not applicable', 'verified', rules.not_applicable ?? 0),
        ...counted('team rules', 'broken', 'failed', required, 'a requirement'),
        ...counted('team rules', 'broken', 'noted', (rules.broken ?? 0) - required, 'guidance, never blocks'),
        ...counted('team rules', 'not answered', 'not verified', (rules.served ?? 0) - answered),
    ];
}

/** Lessons the compiled checks covered are verified by them; the rest only by what the judges answered, lesson by lesson. */
function lessonRows({ review, reviewer }: ReadinessInput, record: ReviewRecord | undefined, missing: string | undefined): CoverageRow[] {
    const compiled = counted('lessons', 'covered by compiled checks', 'verified', review.covered.length);
    if (!record) return [...compiled, notChecked('lessons', 'other team lessons', missing)];
    const lessons = record.verified?.lessons;
    if (!lessons) return [...compiled, { category: 'lessons', item: 'other team lessons', state: 'not verified', detail: NOT_RECORDED }];
    const answers = reviewer?.lessonAnswers ?? { repeated: lessons.applied ?? 0, notRepeated: 0 };
    return [
        ...compiled,
        ...counted('lessons', 'not repeated', 'verified', answers.notRepeated),
        ...counted('lessons', 'repeated by this change', 'noted', answers.repeated),
        ...counted('lessons', 'not answered', 'not verified', (lessons.served ?? 0) - answers.repeated - answers.notRepeated),
    ];
}

function pointRows(record: ReviewRecord): CoverageRow[] {
    if (record.blind) return [{ category: 'human review points', item: 'human review points', state: 'not verified', detail: 'not read (--blind)' }];
    const points = record.verified?.prior_points;
    if (!points) return [{ category: 'human review points', item: 'human review points', state: 'not verified', detail: NOT_RECORDED }];
    return [
        ...counted('human review points', 'resolved', 'verified', points.resolved ?? 0),
        ...counted('human review points', 'open', 'failed', points.open ?? 0),
        ...counted('human review points', 'to answer in the reply', 'not verified', points.answer_in_reply ?? 0),
    ];
}
