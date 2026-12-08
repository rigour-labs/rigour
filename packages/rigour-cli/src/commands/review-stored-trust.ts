/**
 * Where `rigour review` does not trust a stored reviewer verdict (core review/reviewer/stored.ts): an enforcing run
 * (`--independent`) and CI. A verdict in the store there may have been imported (`rigour review-import`) from a cache
 * a pull request's own runs can write, so it is never read; readiness says the model review is not verified, and why
 * (core review/readiness.ts), never that it passed.
 */
export interface StoredTrustOptions { independent?: boolean; ci?: boolean; githubSummary?: boolean }

const OFF = new Set(['', '0', 'false']);

/** Where a stored verdict is not trusted (`in enforcing run`, `in CI`), or undefined where it is. */
export function storedVerdictDistrust(options: StoredTrustOptions, env: NodeJS.ProcessEnv = process.env): string | undefined {
    if (options.independent) return 'in enforcing run';
    const ci = !OFF.has(String(env.CI ?? '').trim().toLowerCase()) || env.GITHUB_ACTIONS === 'true';
    return ci || options.ci || options.githubSummary ? 'in CI' : undefined;
}
