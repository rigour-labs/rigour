/** Where a briefing is for and whether it is on there: what `rigour brief` and the agents' hooks read alike. */
import { spawnSync } from 'child_process';
import { loadHookConfig } from '../commands/hooks-stop.js';

export function gitOut(cwd: string, args: string[]): string | undefined {
    const run = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 5000 });
    return run.status === 0 ? run.stdout.trim() : undefined;
}

/** The repository's top, where its rigour.yml, rules and briefing state live; undefined outside a repository. */
export const repositoryTopOf = (dir: string): string | undefined => gitOut(dir, ['rev-parse', '--show-toplevel']) || undefined;

export interface BriefSettings { off: boolean; max: number; lessons?: 'verified' | 'all' | 'off' }

/** Whether briefings are switched off here: the team's rigour.yml or the person's environment. */
export async function briefSettings(cwd: string): Promise<BriefSettings> {
    if (/^(0|false|off|no)$/i.test(process.env.RIGOUR_BRIEF?.trim() ?? '')) return { off: true, max: 0 };
    try {
        const config = await loadHookConfig(cwd);
        // The same lessons the team's reviewer checks a change against (gates.deep.review_lessons), before the code exists.
        return { off: config.brief?.enabled === false, max: config.brief?.max_items ?? 10, ...(config.gates.deep?.review_lessons ? { lessons: config.gates.deep.review_lessons } : {}) };
    } catch {
        return { off: false, max: 10 }; // a broken rigour.yml is reported by the checks, not by a briefing
    }
}
