// One pull request through Rigour's reviewer, by the backtest's own replay (`runBacktest`): a detached checkout of the
// head, the settings of this run and not the reviewed project's, no lessons, codex in a home of its own. The review is
// blind: no pull request is looked up, so no description, title or human comment reaches the judge.
import path from 'path';
import { modelsIn } from './answers.mjs';
import { backtestJudgeHomes, defaultExec, reviewChange, reviewerInputs, runBacktest, runReviewer, VerdictStore } from './core.mjs';
import { findingsOf, peeked } from './findings.mjs';

/** Reviews `commits` in the run's repository. `offLimits` are the folders a judge must not have read. */
export async function reviewOne({ repo, config, settings, id, commits, offLimits, progress }) {
    let seen;
    const models = new Set();
    // The CLI names the model it ran; the reviewer's record names one only when the settings do.
    const exec = async (command, args, options) => {
        const run = await defaultExec(command, args, options);
        for (const model of modelsIn(run.stdout)) models.add(model);
        return run;
    };
    const collect = async (worktree, round, used) => {
        const review = await reviewChange({ cwd: worktree, config: used, source: { mode: 'base', base: round.base }, typed: true, projectCode: false });
        const { homes } = backtestJudgeHomes(path.join(path.dirname(worktree), 'judge-home'));
        const reviewer = await runReviewer(worktree, round.base, used, exec, progress, { blind: true, trigger: 'backtest', force: true, judgeHomes: homes, ...reviewerInputs(review) });
        const store = await VerdictStore.open(worktree, defaultExec);
        const verdict = reviewer.recordPath ? store.readJson(reviewer.recordPath.replace(/\.record\.json$/, '.json')) : undefined;
        seen = { checks: review.findings, reviewer, peeked: peeked(verdict, worktree, offLimits) };
        return { items: [] };
    };
    const round = { id, commit: commits.head, base: commits.base, points: [], must_not_flag: [] };
    // No dependencies are installed: each of the projects would be a full install, and none of their code runs.
    const [result] = await runBacktest(repo, config, { rounds: [round] }, { shareDeps: true, configFile: settings, exec, progress, collect });
    const { reviewer } = seen;
    const answered = (reviewer.outcome === 'passed' || reviewer.outcome === 'findings') && seen.peeked.length === 0;
    return {
        id, at: new Date().toISOString(), answered,
        ...(answered ? {} : { why: seen.peeked.length ? `the judge read files outside the change that hold answers: ${[...new Set(seen.peeked)].join(', ')}` : reviewer.reason ?? reviewer.outcome }),
        findings: answered ? findingsOf(seen.checks, reviewer) : [],
        seconds: Math.round(result.durationMs / 1000),
        usd: reviewer.spentUsd ?? null, tokens: reviewer.tokens ?? null, runs: reviewer.runs ?? 0,
        judges: (reviewer.record?.judges ?? []).map(j => ({ judge: j.reviewer, version: j.version ?? null, model: j.model ?? null, ...(j.outside_repo ? { alsoRead: j.outside_repo } : {}) })),
        models: [...models], mode: reviewer.mode ?? null,
    };
}
