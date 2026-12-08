/**
 * A trusted review bot (review.trusted_bots, learn-from-reviews.ts) on a login many writers share. Every workflow in a
 * repository posts as `github-actions[bot]`, so anyone who can run one (a pull request's own workflow included) can
 * write as it, marker and all. Its points stay candidates either way, a person deciding each; `rigour doctor`,
 * `rigour setup --github` and `rigour learn-reviews` say so, so a team names its bot's own login instead.
 */

import type { TrustedBot } from './learn-from-reviews.js';

const SHARED_LOGINS = new Set(['github-actions[bot]', 'github-actions']);

/** The configured logins anyone running a workflow can post as, as written. */
export function sharedTrustedBots(bots: readonly TrustedBot[] | undefined): string[] {
    return (bots ?? []).map(b => b.login).filter(login => SHARED_LOGINS.has(login.trim().toLowerCase()));
}

export function sharedBotWarning(login: string): string {
    return `review.trusted_bots lists ${login}, a login every workflow posts as: anyone who can run a workflow can write as your bot, a marker included. `
        + "Its points stay candidates a person decides; name your review bot's own login (a GitHub App) instead.";
}
