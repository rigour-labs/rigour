/**
 * `rigour backtest`: how good the review is on this repository's own history. Each round in
 * `.rigour/backtest.json` is a commit a person reviewed; the review runs on it with that review
 * hidden, and the score says which of the person's points Rigour would have caught before them,
 * and whether it would have blocked code the person called good. Exit 1 until every point is
 * caught with no false block, so a rule change is measured, not believed.
 */
import chalk from 'chalk';
import path from 'path';
import { comparePrompts, formatPrompts, backtestLast, backtestPassed, formatBacktest, formatLast, loadLedger, runBacktest, scaffoldLedger, unadjudicatedTotal, LEDGER_PATH } from '@rigour-labs/core';
import { loadConfig, UsageError } from './review-config.js';

export interface BacktestOptions { round?: string; reviewer?: boolean; json?: boolean; config?: string; last?: string; shareDeps?: boolean; configNow?: boolean; depsEnv?: boolean; comparePrompts?: boolean }

/** What every round is held to besides its commit: the settings (the file -c names, as it is today), and how its dependencies are installed. */
function replayOptions(cwd: string, options: BacktestOptions) {
    return { shareDeps: options.shareDeps, configNow: options.configNow, depsEnv: options.depsEnv, configFile: options.config ? path.relative(cwd, path.resolve(cwd, options.config)) : undefined };
}

export async function backtestCommand(cwd: string, options: BacktestOptions): Promise<number> {
    const config = await loadConfig(cwd, options);
    if (options.comparePrompts) {
        if (options.last !== undefined) throw new UsageError(`--compare-prompts runs on the ledger (${LEDGER_PATH}), not with --last: write one with \`rigour backtest init --pr <number>\``);
        const compared = await comparePrompts(cwd, config, loadLedger(cwd), { round: options.round, ...replayOptions(cwd, options), progress: message => process.stderr.write(`${message}\n`) });
        console.log(options.json ? JSON.stringify(compared, null, 2) : formatPrompts(compared));
        return compared.rounds && !compared.left_out.length ? 0 : 1;
    }
    if (options.last !== undefined) {
        const last = Number(options.last);
        if (!Number.isInteger(last) || last <= 0) throw new UsageError('--last takes how many merged pull requests to run, a positive number');
        const report = await backtestLast(cwd, config, { last, reviewer: options.reviewer, ...replayOptions(cwd, options), progress: message => process.stderr.write(`${message}\n`) });
        if (options.json) console.log(JSON.stringify(report, null, 2));
        else console.log((report.blocksOnApproved.length ? chalk.red : chalk.green)(formatLast(report)));
        return report.blocksOnApproved.length ? 1 : 0;
    }
    const ledger = loadLedger(cwd);
    const results = await runBacktest(cwd, config, ledger, {
        round: options.round,
        reviewer: options.reviewer,
        ...replayOptions(cwd, options),
        progress: message => process.stderr.write(`${message}\n`),
    });
    const passed = backtestPassed(results);
    if (options.json) console.log(JSON.stringify({ passed, unadjudicated: unadjudicatedTotal(results), rounds: results }, null, 2));
    else console.log((passed ? chalk.green : chalk.red)(formatBacktest(results)));
    return passed ? 0 : 1;
}

export async function backtestInitCommand(cwd: string, options: { pr: string; config?: string }): Promise<number> {
    const pr = Number(options.pr);
    if (!Number.isInteger(pr) || pr <= 0) throw new UsageError('--pr takes the pull request number');
    const config = await loadConfig(cwd, options);
    const { rounds, incomplete } = await scaffoldLedger(cwd, pr, config);
    console.log(`${LEDGER_PATH}: ${rounds.length} round(s) from pull request ${pr}, ${rounds.reduce((n, r) => n + r.points.length, 0)} point(s)`);
    if (incomplete) console.log(chalk.yellow(`${incomplete} point(s) need a pattern before the ledger runs (search for "needs")`));
    return 0;
}
