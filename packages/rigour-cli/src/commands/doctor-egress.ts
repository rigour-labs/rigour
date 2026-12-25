/**
 * `rigour doctor`'s network section: every address Rigour would contact with this environment and rigour.yml, from
 * core's egressPlan. Hosts only: never a key, a password or a URL's query (docs/GATEWAY.md).
 */
import chalk from 'chalk';
import { egressPlan, judgeIsolation, resolveReviewer, loadSettings, loadTeamConfiguration, type EgressLine, type EgressPlan } from '@rigour-labs/core';
import { appliedProfile } from '@rigour-labs/core/profile';
import { loadConfig } from './review-config.js';

const MARK = { on: chalk.green('●'), off: chalk.dim('○'), refused: chalk.yellow('✕') } as const;
const GROUPS: Array<[EgressLine['group'], string]> = [
    ['rigour', "Rigour's own calls"], ['reviewer', 'Reviewer CLIs (their own calls)'], ['team', 'Team database'], ['tools', 'Programs Rigour starts (their own network settings)'],
];

const PROXY: Record<EgressPlan['proxy'], string> = {
    none: 'no proxy variable set',
    on: 'HTTPS_PROXY / HTTP_PROXY honoured',
    'on-loopback-proxied': 'HTTPS_PROXY / HTTP_PROXY honoured (NODE_USE_ENV_PROXY=1), but calls to this machine go through the proxy too: add localhost,127.0.0.1,::1 to NO_PROXY, or use Node 24.14 or later',
    unsupported: 'proxy variables set, but this Node does not apply them: start it with NODE_USE_ENV_PROXY=1 (Node 22.21 or later), or use Node 24.14 or later',
    invalid: 'proxy variables set, but not a URL Node accepts',
};

/** The lines of the section: what `printEgress` prints. */
function egressLines(plan: EgressPlan): string[] {
    const out = [`  Offline mode: ${plan.offline ? chalk.yellow('on (RIGOUR_OFFLINE=1)') : 'off'}    Proxy: ${PROXY[plan.proxy]}`];
    for (const [group, title] of GROUPS) {
        out.push(chalk.dim(`  ${title}`));
        for (const l of plan.lines.filter(x => x.group === group)) out.push(`  ${MARK[l.state]} ${l.what}: ${l.address} ${chalk.dim(`(${l.note}; from ${l.source})`)}`);
    }
    if (!plan.offline && plan.refusedOffline.length) {
        out.push(chalk.dim(`  RIGOUR_OFFLINE=1 would refuse: ${plan.refusedOffline.map(l => l.what).join('; ')}`));
    }
    return out;
}

/** Prints the network section for the repository at `cwd`. */
export async function printEgress(cwd: string): Promise<void> {
    const config = await loadConfig(cwd, {}).catch(() => undefined);
    const reviewer = config?.review?.reviewer;
    const deps = config?.gates?.deprecated_dependencies;
    const team = await loadTeamConfiguration().catch(() => null);
    const settings = loadSettings();
    const deepBaseUrl = settings.deep?.apiBaseUrl;
    const resolved = config && resolveReviewer(config);
    const focus = config?.gates?.team_rules?.enabled !== false && settings.reviewer?.enabled !== false;
    const plan = egressPlan({
        cwd,
        reviewers: resolved?.reviewers ?? ['claude'],
        reviewerEnabled: !!resolved?.enabled || focus,
        ...(reviewer?.reviewers?.includes('api') && reviewer.api ? { apiJudgeUrl: reviewer.api.url } : {}),
        registryCheck: { enabled: !!deps?.enabled, ...(deps?.registry ? { registry: deps.registry } : {}) },
        ...(deepBaseUrl ? { deepBaseUrl } : {}),
        ...(team?.databaseUrl ? { teamDatabaseUrl: team.databaseUrl } : {}),
        codexEnv: judgeIsolation('codex', appliedProfile()).env,
    });
    console.log(chalk.bold('Network'));
    for (const text of egressLines(plan)) console.log(text);
    if (focus && plan.lines.some(l => l.group === 'reviewer' && l.state === 'on')) {
        console.log('  A local review can automatically send unresolved must rules and changed lines to an eligible reviewer CLI.');
    }
    console.log('');
}
