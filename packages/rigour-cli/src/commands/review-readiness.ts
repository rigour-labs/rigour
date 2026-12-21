/**
 * The readiness verdict in `rigour review` (core review/readiness.ts): "Technically ready: … · Product ready: …" and
 * the coverage table, in the terminal, the CI text, `--json` and `--github-summary`. It reads the review; it never
 * changes the status, the exit code or what blocks.
 */
import chalk from 'chalk';
import { coverageText, readinessLine, readinessMarkdown, type Readiness } from '@rigour-labs/core';

/** The terminal's width, less a margin; CI logs and pipes have none, and read 100 columns. */
function terminalWidth(): number {
    return Math.max(60, (process.stdout.columns || 102) - 2);
}

/**
 * The readiness line, then the coverage table. `table: false` (the terminal, unless --all) replaces the table with one
 * line that says what the readiness line is and how to see the table: a person reading a review should not have to
 * guess what "Technically ready" means, or read ten rows of what was not verified after every review.
 */
export function printReadiness(r: Readiness, color = true, width = terminalWidth(), options: { table?: boolean } = {}): void {
    console.log(color ? chalk.bold(readinessLine(r)) : readinessLine(r));
    if (options.table === false) {
        const explain = `  What this review could verify; it never changes the verdict. Check by check: rigour review --all (docs/CI.md, "Ready, and what was verified")`;
        console.log(color ? chalk.dim(explain) : explain);
    } else {
        for (const line of coverageText(r, width - 2)) console.log(color ? chalk.dim(`  ${line}`) : `  ${line}`);
    }
    console.log('');
}

export function readinessSummary(r: Readiness): string {
    return ['', ...readinessMarkdown(r)].join('\n');
}
