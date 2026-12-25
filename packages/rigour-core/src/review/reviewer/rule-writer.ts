/**
 * The model call behind turning reviews into rules (review-learning/rules-from-reviews.ts): the
 * team's first installed reviewer CLI, isolated and read-only exactly as a judge is, its spend
 * counted with the reviewer's and stopped by the same caps (caps.ts): the day's runs and dollars, and
 * max_usd_per_review for one rule-writing run; its answer redacted as every judge's (redact.ts). No CLI, or a cap reached: undefined, and the points stay
 * as the person wrote them.
 */
import type { Config } from '../../types/index.js';
import type { RuleWriter } from '../../review-learning/rules-from-reviews.js';
import { ADAPTERS, isReviewerName, resolveAdapter } from './adapters.js';
import type { Exec } from './exec.js';
import { offlineReviewerRefusal } from './reviewer-endpoint.js';
import { judgeUnset } from './judge-env.js';
import { judgeIsolation } from './judge-isolation.js';
import { judgeRefusal, readOnlyConfig } from './codex-model.js';
import { redactRun } from './redact.js';
import { appliedProfile } from '../../utils/profile.js';
import { resolveReviewer } from './settings.js';
import { VerdictStore } from './store.js';
import { capOrigin, overBudget, reviewBudget } from './caps.js';

export async function ruleWriterFor(cwd: string, config: Config, exec: Exec, progress: (line: string) => void = () => undefined): Promise<RuleWriter | undefined> {
    const settings = capOrigin(resolveReviewer(config), cwd);
    let chosen: { name: keyof typeof ADAPTERS; binary: string; version: string; env: Record<string, string> } | undefined;
    // The same judges a review may run under this profile, with the same isolation.
    const profile = appliedProfile();
    for (const name of settings.reviewers.filter(isReviewerName)) {
        const found = await resolveAdapter(ADAPTERS[name], cwd, exec);
        const isolated = found ? judgeIsolation(name, profile) : undefined;
        // The person's own repository: a judge is refused only when it cannot be kept from its config (codex-model.ts).
        const refused = found && isolated ? offlineReviewerRefusal(name, process.env, isolated.env) ?? judgeRefusal(name, found.version, false, isolated.env) : undefined;
        if (refused) progress(`rules from reviews: ${refused}`);
        if (found && isolated && !isolated.skip && !refused) {
            chosen = { name, binary: found.binary, version: found.version, env: { ...ADAPTERS[name].env, ...isolated.env } };
            break;
        }
    }
    const store = await VerdictStore.open(cwd, exec);
    if (!chosen || !store) return undefined;
    const { name, binary, version, env } = chosen;
    const model = settings.models[name] ?? (name === 'claude' ? settings.model : undefined);
    let spent = 0; // this rule-writing run, against max_usd_per_review
    return async prompt => {
        const capped = overBudget(store.spend(), settings, 1, spent);
        if (capped) {
            progress(`rules from reviews: ${capped}; the rest stay as people wrote them`);
            return undefined;
        }
        const budgetUsd = reviewBudget(settings.max_usd_per_review, spent);
        const run = redactRun(await exec(binary, ADAPTERS[name].args(prompt, model, { version, budgetUsd, ...readOnlyConfig(name, env) }), { cwd, timeoutMs: settings.timeout_ms, unset: judgeUnset(name, settings.judge_env), ...(Object.keys(env).length ? { env } : {}) }));
        const answer = ADAPTERS[name].answer(run.stdout);
        store.addSpend(1, answer.costUsd);
        spent += answer.costUsd ?? 0;
        return run.exitCode === 0 ? answer.text : undefined;
    };
}
