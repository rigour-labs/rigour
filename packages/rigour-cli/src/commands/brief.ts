/**
 * The briefing an agent gets before it writes: `rigour brief` for a person or any agent, and the two hook commands an
 * install gives Claude Code for it. Off unless installed with `rigour hooks init --brief`; `brief.enabled: false` in
 * rigour.yml or RIGOUR_BRIEF=0 stops it wherever it is installed.
 */
import { spawnSync } from 'child_process';
import chalk from 'chalk';
import { briefingText, briefTask, ghOfflineRefusal, goalMeaning, isGitRepository, refreshAutomaticIndex } from '@rigour-labs/core';
import { briefSettings, repositoryTopOf } from '../agents/brief-settings.js';
import { readAgentEvent } from '../agents/event.js';
import { atMoment } from '../agents/moments.js';
import { PARTS } from '../agents/parts.js';
import { replyTo } from '../agents/say.js';
import { fetchTeamInBackground } from '../agents/team-fetch.js';

/** `rigour brief [goal]`: the briefing for the task in this checkout, as text or JSON. The goal, else the pull request's title and description, else the branch. */
export async function briefCommand(start: string, goal: string | undefined, options: { files?: string; json?: boolean }): Promise<number> {
    const cwd = repositoryTopOf(start) ?? start;
    const { off, max, lessons } = await briefSettings(cwd);
    if (off) {
        if (options.json) console.log(JSON.stringify({ off: true, items: [] }));
        else console.error(chalk.yellow('Briefings are switched off here (brief.enabled: false in rigour.yml, or RIGOUR_BRIEF=0).'));
        return 0;
    }
    await fetchTeamInBackground(cwd); // for the next one: this one never waits for the network
    await refreshAutomaticIndex(cwd).catch(() => 0); // an index that cannot be refreshed is read as it is
    const files = options.files?.split(',').map(f => f.trim()).filter(Boolean);
    const asked = goal?.trim() || pullRequestGoal(cwd);
    const meaning = await goalMeaning(cwd, asked);
    const briefing = briefTask(cwd, { goal: asked, ...(meaning ? { meaning } : {}), ...(files?.length ? { files } : {}), limit: max, agent: 'cli', ...(lessons ? { lessons } : {}) });
    // One briefing, rendered once: the JSON carries the same items and the very text the plain output prints.
    const text = briefingText(briefing);
    if (options.json) console.log(JSON.stringify({ ...briefing, text }, null, 2));
    else console.log(text || chalk.dim(nothingToBrief(cwd, briefing.files)));
    return 0;
}

/** Why a briefing is empty: outside git there is no repository to read; inside, nothing applies yet. */
function nothingToBrief(cwd: string, files: string[]): string {
    if (!isGitRepository(cwd)) return 'Nothing to brief: this folder is not a git repository. rigour brief reads a repository\'s rules, review lessons and git history: run it inside one.';
    return `Nothing to brief: no rule, lesson, build script or history of this repository applies to ${files.length ? files.join(', ') : 'this task'} yet.`;
}

/**
 * Claude Code's prompt hook (`hooks brief`) and, where the secret check does not run there too, its hook before an edit
 * (`hooks brief-file`): what Rigour says at the payload's moment (agents/parts.ts), the briefing first. Prints nothing
 * when switched off, for a payload that is no agent's, or when there is nothing to say.
 */
export async function hooksBriefCommand(stdin: string, fallbackCwd: string): Promise<string> {
    const event = readAgentEvent(stdin, fallbackCwd);
    return event ? replyTo(event, await atMoment(event, PARTS)) : '';
}

/** `rigour hooks brief-file <file>` at a terminal: the hook reads its file from the payload, so say where one file's brief is. */
export function briefFileArgumentRefusal(file: string): string {
    return `rigour hooks brief-file reads an agent's hook payload on stdin, not a file name. For the brief on ${file}: rigour brief --files ${file}`;
}

export const hooksBriefFileCommand = hooksBriefCommand;

/** The pull request's title and description as the goal, when gh can read one quickly; undefined otherwise. */
function pullRequestGoal(cwd: string): string | undefined {
    const refused = ghOfflineRefusal(['pr'], cwd);
    if (refused) {
        process.stderr.write(`Brief: no pull request goal read (${refused})\n`);
        return undefined;
    }
    const view = spawnSync('gh', ['pr', 'view', '--json', 'title,body'], { cwd, encoding: 'utf8', timeout: 5000 });
    if (view.status !== 0) return undefined;
    try {
        const pr = JSON.parse(view.stdout);
        return [pr.title, pr.body].filter((t: unknown) => typeof t === 'string' && t.trim()).join('\n') || undefined;
    } catch {
        return undefined;
    }
}
