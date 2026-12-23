// The benchmark's own counting (its step3_judge_comments.py evaluate_review and analysis/score_profiles.py), so a number
// printed here means what the published ones mean. Pure: no file, no model. scoring.test.mjs pins each rule.

/** Which golden categories count, per scoring profile. */
export const PROFILES = {
    strict: ['bug', 'security', 'concurrency', 'data', 'api'],
    core: ['bug', 'security', 'concurrency', 'data', 'api', 'perf', 'test_gap', 'doc_defect'],
    all: ['bug', 'security', 'concurrency', 'data', 'api', 'perf', 'test_gap', 'doc_defect', 'style', 'speculative'],
};

/** Each candidate's text to the texts of its duplicates; no groups means no candidate has any. */
function siblings(candidates, groups) {
    const map = new Map();
    for (const group of groups ?? []) {
        const texts = group.filter(i => i < candidates.length).map(i => candidates[i]);
        for (const text of texts) map.set(text, texts.filter(other => other !== text));
    }
    return map;
}

/**
 * One tool on one pull request, in the shape of the benchmark's evaluations.json. `answerOf(golden, candidate)` is the
 * judge's answer: `{ match, confidence, reasoning }`, or `{ error }`, which matches nothing and is counted as an error.
 * - A golden comment is found once, however many candidates match it.
 * - A candidate that matches any golden comment is never a false positive, and neither are its duplicates.
 * - Candidates with the same text are one, and so are golden comments.
 */
export function evaluate(golden, candidates, groups, answerOf) {
    if (golden.length === 0) return { skipped: true, reason: 'No golden comments' };
    const found = new Map(golden.map(g => [g.comment, { golden: g, matched: false, confidence: 0 }]));
    const matched = new Map(candidates.map(text => [text, false]));
    const same = siblings(candidates, groups);
    const errors = [];
    for (const { comment } of golden) for (const candidate of candidates) {
        const answer = answerOf(comment, candidate);
        if (answer.error) errors.push({ golden: comment, candidate, error: answer.error });
        if (answer.error || !answer.match) continue;
        for (const text of [candidate, ...(same.get(candidate) ?? [])]) matched.set(text, true);
        // Confidence only decides which candidate is named for the golden comment.
        const entry = found.get(comment);
        const confidence = answer.confidence ?? 0;
        if (!entry.matched || confidence > entry.confidence) Object.assign(entry, { matched: true, confidence, candidate, reasoning: answer.reasoning });
    }
    const label = g => ({ golden_comment: g.comment, severity: g.severity ?? null, category: g.category ?? null });
    // With no candidate at all the benchmark lists every golden comment as missed, one with a repeated text twice.
    const entries = candidates.length ? [...found.values()] : golden.map(g => ({ golden: g, matched: false }));
    const truePositives = entries.filter(e => e.matched).map(e => ({ ...label(e.golden), matched_candidate: e.candidate, confidence: e.confidence, reasoning: e.reasoning ?? null }));
    const falseNegatives = entries.filter(e => !e.matched).map(e => label(e.golden));
    const falsePositives = [...matched].filter(([, hit]) => !hit).map(([candidate]) => ({ candidate }));
    const tp = truePositives.length;
    return {
        skipped: false, true_positives: truePositives, false_positives: falsePositives, false_negatives: falseNegatives, errors,
        total_candidates: candidates.length, total_golden: golden.length, tp, fp: falsePositives.length, fn: falseNegatives.length, errors_count: errors.length,
        precision: candidates.length ? tp / candidates.length : 0, recall: tp / golden.length,
    };
}

/**
 * One evaluation's counts under a profile. A match on a golden comment whose category the profile leaves out counts
 * neither way; a missed one is not a miss; false positives are the same under every profile.
 */
export function tally(evaluation, profile, categories = new Map()) {
    const counts = PROFILES[profile];
    const inProfile = entry => counts.includes(entry.category || categories.get(entry.golden_comment) || '');
    return {
        tp: evaluation.true_positives.filter(inProfile).length,
        fp: evaluation.fp,
        fn: evaluation.false_negatives.filter(inProfile).length,
        candidates: evaluation.total_candidates,
    };
}

/** The sums over pull requests, and the scores of the sums (never an average of each pull request's score). */
export function totals(tallies) {
    const sum = key => tallies.reduce((n, t) => n + t[key], 0);
    const [tp, fp, fn, candidates] = ['tp', 'fp', 'fn', 'candidates'].map(sum);
    const precision = tp + fp ? tp / (tp + fp) : 0;
    const recall = tp + fn ? tp / (tp + fn) : 0;
    const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
    return { prs: tallies.length, tp, fp, fn, precision, recall, f1, perPr: tallies.length ? candidates / tallies.length : 0 };
}

/** Each tool's totals over an evaluations.json, on `urls` only when given. A review the benchmark skipped is not counted. */
export function scoreTools(evaluations, profile, categories, urls) {
    const tools = new Map();
    for (const [url, byTool] of Object.entries(evaluations)) {
        if (urls && !urls.has(url)) continue;
        for (const [tool, evaluation] of Object.entries(byTool)) {
            if (!evaluation.skipped) tools.set(tool, [...(tools.get(tool) ?? []), tally(evaluation, profile, categories)]);
        }
    }
    return new Map([...tools].map(([tool, tallies]) => [tool, totals(tallies)]));
}

/** A small seeded generator (mulberry32): the same runs give the same interval on every machine. */
function seeded(seed) {
    let state = seed;
    return () => {
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
    };
}

/**
 * How far B's F1 is from A's on the same pull requests (`a[i]` and `b[i]` are one pull request), with a 95% interval
 * from drawing the pull requests again with replacement: what choosing other pull requests could have shown.
 */
export function f1Difference(a, b, draws = 2000) {
    const random = seeded(1);
    const difference = picks => totals(picks.map(i => b[i])).f1 - totals(picks.map(i => a[i])).f1;
    const all = a.map((_, i) => i);
    const samples = Array.from({ length: draws }, () => difference(all.map(() => Math.floor(random() * all.length)))).sort((x, y) => x - y);
    return { difference: difference(all), low: samples[Math.floor(draws * 0.025)], high: samples[Math.ceil(draws * 0.975) - 1] };
}
