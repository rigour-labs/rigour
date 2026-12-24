// What a run says: Rigour's scores beside the published tools' on the same pull requests, who judged, what was not
// scored and why, and how two runs differ. Every heading says how much of the benchmark it covers.
import { published, publishedJudges, sameJudge } from './clone.mjs';
import { f1Difference, scoreTools, tally, totals } from './scoring.mjs';

const percent = x => `${(100 * x).toFixed(1)}%`;
const points = x => `${x >= 0 ? '+' : ''}${(100 * x).toFixed(1)}`;
const dollars = usd => `$${usd.toFixed(2)}`;
const COLUMNS = ['Tool', 'Precision', 'Recall', 'F1', 'TP', 'FP', 'FN', 'Findings/PR'];

/** Rows as a plain table: the first column to the left, numbers to the right. */
function table(rows, columns = COLUMNS) {
    const all = [columns, ...rows];
    const widths = columns.map((_, i) => Math.max(...all.map(row => String(row[i]).length)));
    return all.map(row => `  ${row.map((cell, i) => (i ? String(cell).padStart(widths[i]) : String(cell).padEnd(widths[i]))).join('  ')}`.trimEnd());
}

const rowOf = (name, t) => [name, percent(t.precision), percent(t.recall), percent(t.f1), t.tp, t.fp, t.fn, t.perPr.toFixed(1)];
const byF1 = ([, a], [, b]) => b.f1 - a.f1;

/** The golden comments a profile counts on `urls`: a published tool scored on another number was scored on an older set. */
function goldenCount(clone, profile, urls) {
    const evaluations = clone.entries.filter(e => urls.has(e.url)).map(e => ({ true_positives: [], false_negatives: e.golden.map(g => ({ golden_comment: g.comment, category: g.category })), fp: 0, total_candidates: 0 }));
    return totals(evaluations.map(e => tally(e, profile, clone.categories))).fn;
}

/** A published judge's tools on `urls`, best F1 first, without those the benchmark hides or scored on an older golden set. */
function publishedScores(clone, judge, profile, urls, hidden) {
    const expected = goldenCount(clone, profile, urls);
    const scores = [...scoreTools(published(clone, judge), profile, clone.categories, urls)].filter(([tool]) => !hidden(tool)).sort(byF1);
    const current = ([, t]) => t.tp + t.fn === expected;
    return { scores: scores.filter(current), older: scores.filter(s => !current(s)).map(([tool]) => tool) };
}

/** A judge's published table, counted from each tool's matched and unmatched comments, never read from a printed score. */
export function publishedTable(clone, judge, profile, hidden) {
    const { scores, older } = publishedScores(clone, judge, profile, new Set(clone.entries.map(e => e.url)), hidden);
    return [`${judge}, profile ${profile}, ${clone.entries.length} pull requests`, ...table(scores.map(([tool, t]) => rowOf(tool, t))), ...leftOut(older)];
}

const leftOut = older => (older.length ? [`  left out, scored on an older set of golden comments: ${older.join(', ')}`] : []);

/** A section's first line: how much of the benchmark a number covers, said before the number. */
function coverage(scored, clone) {
    const [n, all] = [scored.size, clone.entries.length];
    return n === all ? `All ${all} pull requests scored.` : `PARTIAL: ${n} of ${all} pull requests scored. Every number below is on those ${n} only, the published tools' included, and is not a result on the benchmark.`;
}

/** Lowest to highest across the published judges, which is how much the judge alone moves a published number. */
function range(values) {
    const [low, high] = [Math.min(...values), Math.max(...values)];
    return `${(100 * low).toFixed(0)}-${(100 * high).toFixed(0)}%`;
}

function rangeRows(clone, profile, urls, hidden) {
    const byTool = new Map();
    for (const judge of publishedJudges(clone)) for (const [tool, t] of publishedScores(clone, judge, profile, urls, hidden).scores) byTool.set(tool, [...(byTool.get(tool) ?? []), t]);
    const best = totalsOfTool => Math.max(...totalsOfTool.map(t => t.f1));
    return [...byTool].sort(([, a], [, b]) => best(b) - best(a)).map(([tool, ts]) => [tool, ...['precision', 'recall', 'f1'].map(key => range(ts.map(t => t[key]))), ts.length]);
}

/**
 * One judge's section. `evaluations` has Rigour's rows and any published tool judged again here; `judge` says who
 * judged: `{ through, models }`, or `{ pipeline: folder }` when the benchmark's own code did.
 */
export function judgeSection(clone, { evaluations, judge, profile, hidden }) {
    const urls = new Set(Object.keys(evaluations));
    const ours = [...scoreTools(evaluations, profile, clone.categories, urls)];
    const same = judge.pipeline ?? (judge.models.length === 1 ? sameJudge(publishedJudges(clone), judge.models[0]) : undefined);
    const who = judge.pipeline ? `the benchmark's own pipeline (${judge.pipeline})` : `${judge.models.join(' and ') || 'a model the CLI did not name'}, through ${judge.through} on this machine`;
    const lines = [coverage(urls, clone), `Judge: ${who}.`];
    const json = { judge, profile, scored: urls.size, of: clone.entries.length, comparable: !!same && publishedJudges(clone).includes(same), tools: Object.fromEntries(ours) };
    if (json.comparable) {
        const { scores, older } = publishedScores(clone, same, profile, urls, hidden);
        const here = new Set(ours.map(([tool]) => tool));
        const rows = [...ours.map(([tool, t]) => [tool.startsWith('rigour') ? `> ${tool}` : `${tool} (judged here)`, t]), ...scores.map(([tool, t]) => [here.has(tool) ? `${tool} (published)` : tool, t])];
        lines.push(`Published tools: scored by the same judge model (${same}), on the same pull requests.`, '', ...table(rows.sort(byF1).map(([name, t]) => rowOf(name, t))));
        lines.push(...leftOut(older));
        json.published = Object.fromEntries(scores);
    } else {
        lines.push('', ...table(ours.sort(byF1).map(([tool, t]) => rowOf(tool.startsWith('rigour') ? `> ${tool}` : `${tool} (judged here)`, t))));
        lines.push('', `INDICATIVE ONLY: no published result was judged by this model, and numbers from different judges are not directly comparable. Below, each published tool on the same pull requests, lowest to highest over the ${publishedJudges(clone).length} published judges. To compare like with like, judge a published tool here too (--rejudge coderabbit).`, '');
        lines.push(...table(rangeRows(clone, profile, urls, hidden), ['Tool (published)', 'Precision', 'Recall', 'F1', 'Judges']));
    }
    return { lines, json };
}

/** How many findings of each kind Rigour reported, and how many of those matched a golden comment of any category. */
export function byTier(reviews, evaluations) {
    const tiers = new Map();
    for (const review of reviews) {
        const wrong = new Set((evaluations[review.url]?.rigour?.false_positives ?? []).map(f => f.candidate));
        for (const finding of evaluations[review.url]?.rigour ? review.findings : []) {
            const counted = tiers.get(finding.tier) ?? { findings: 0, matched: 0 };
            tiers.set(finding.tier, { findings: counted.findings + 1, matched: counted.matched + (wrong.has(finding.text) ? 0 : 1) });
        }
    }
    return Object.fromEntries(tiers);
}

/** What the reviews cost, as the CLIs reported it. */
export function costLine(reviews, failedUsd) {
    const priced = reviews.filter(r => typeof r.usd === 'number');
    const tokens = reviews.reduce((n, r) => n + (r.tokens ? r.tokens.input + r.tokens.output : 0), 0);
    const usd = priced.reduce((n, r) => n + r.usd, 0);
    const minutes = reviews.reduce((n, r) => n + r.seconds, 0) / 60;
    return `Reviews: ${reviews.length} made, ${priced.length ? `${dollars(usd)} at API prices${priced.length < reviews.length ? ` (${reviews.length - priced.length} reported no cost)` : ''}, ${dollars(usd / priced.length)} each${failedUsd ? `, and ${dollars(failedUsd)} on tries that gave no verdict` : ''}` : 'no cost reported'}, ${tokens.toLocaleString('en-US')} tokens, ${minutes.toFixed(0)} minutes. On a plan this is usage, not a bill.`;
}

/** The pull requests without a score, grouped by why. */
export function notScored(entries) {
    const byWhy = new Map();
    for (const { id, why } of entries) byWhy.set(why, [...(byWhy.get(why) ?? []), id]);
    return byWhy.size ? ['Not scored:', ...[...byWhy].map(([why, ids]) => `  ${ids.length > 6 ? `${ids.length} pull requests` : ids.join(', ')}: ${why}`)] : [];
}

/**
 * Two or more runs on the pull requests every one of them scored. Runs with the same settings show how much a run
 * differs from itself; a difference between settings is called real only when it is larger than that and holds when
 * the pull requests are drawn again.
 */
export function compareRuns(clone, runs, profile, tool = 'rigour') {
    const shared = clone.entries.map(e => e.url).filter(url => runs.every(run => run.evaluations[url]?.[tool] && !run.evaluations[url][tool].skipped));
    if (shared.length === 0) throw new Error('these runs have no scored pull request in common');
    const scored = runs.map(run => ({ ...run, tallies: shared.map(url => tally(run.evaluations[url][tool], profile, clone.categories)) }));
    const pairs = scored.flatMap((a, i) => scored.slice(i + 1).map(b => ({ a, b, identical: a.identity === b.identity, ...f1Difference(a.tallies, b.tallies), changed: a.tallies.filter((t, k) => ['tp', 'fp', 'fn'].some(key => t[key] !== b.tallies[k][key])).length })));
    const same = pairs.filter(p => p.identical);
    const noise = same.length ? Math.max(...same.map(p => Math.abs(p.difference))) : undefined;
    const said = scored.map(run => ({ name: run.name, totals: totals(run.tallies), usd: run.reviews.filter(r => shared.includes(r.url)).reduce((n, r) => n + (r.usd ?? 0), 0) }));
    const lines = [coverage(new Set(shared), clone), `Compared on ${tool}, profile ${profile}.`, '', ...table(said.map(s => [...rowOf(s.name, s.totals), dollars(s.usd)]), [...COLUMNS, 'Reviews cost']), ''];
    for (const p of same) lines.push(`${p.a.name} and ${p.b.name} have the same settings: F1 differs by ${Math.abs(100 * p.difference).toFixed(1)} points, and ${p.changed} of ${shared.length} pull requests scored differently. That is what a run differs from itself by.`);
    if (!same.length) lines.push('No two of these runs have the same settings, so how much a run differs from itself is not known and no difference below can be called real. Run one of them again under another name and compare all three.');
    const verdicts = pairs.filter(p => !p.identical).map(p => {
        const holds = p.low > 0 || p.high < 0;
        const real = noise !== undefined && Math.abs(p.difference) > noise && holds;
        const why = noise === undefined ? 'cannot be judged without a repeated run' : real ? 'larger than a repeated run differs, and it holds when the pull requests are drawn again' : [Math.abs(p.difference) <= noise && 'no larger than a repeated run differs', !holds && 'the interval includes no difference'].filter(Boolean).join('; ');
        lines.push(`${p.a.name} to ${p.b.name}: F1 ${points(p.difference)} points (95% interval ${points(p.low)} to ${points(p.high)}): ${real ? 'a real difference here' : 'not shown to be real'}, ${why}.`);
        return { from: p.a.name, to: p.b.name, f1: p.difference, low: p.low, high: p.high, real };
    });
    if (same.length === 1) lines.push('One repeated pair is a rough measure of how much a run differs from itself; more repeats make it firmer.');
    return { lines, json: { shared: shared.length, of: clone.entries.length, runs: said, identicalRunsDifferBy: noise ?? null, differences: verdicts } };
}
