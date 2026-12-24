/**
 * Whether a change reaches another repository, and where: `rigour review`, the check before an agent finishes and the push
 * all ask here. It reads the other repositories of the same owner beside this one, on this feature's branches where they
 * have one (feature.ts), and follows the names the feature changes to their other end (follow.ts). It only reads, needs no
 * model, says nothing when nothing crosses, and never blocks: a name two repositories share can be a coincidence.
 */
import type { Config } from '../types/index.js';
import { isCi } from '../utils/ci.js';
import { checkoutTop } from '../utils/local-state.js';
import { defaultExec, type Exec } from '../review/reviewer/exec.js';
import { featureOf } from './feature.js';
import { followNames, type OtherEnd, type SharedName } from './follow.js';
import { searchGithub, type GithubSearch } from './github.js';
import { originOf } from './siblings.js';

export interface AcrossInput {
    /** The checkout, at its top. */
    cwd: string;
    /** The change, and the commit it is measured from (its commits say which ticket it is for). */
    diff: string;
    base?: string;
    /** The change's branch, where the checkout is detached from it. */
    branch?: string;
    /** Look on GitHub too for names with no other end here (review and push, never as an agent finishes). */
    github?: { account?: string };
    /** The checkout GitHub's answers are kept in, where this one is a throwaway. */
    state?: string;
    /** The longest any repository's search may take. */
    timeoutMs?: number;
    exec?: Exec;
}

export interface Across {
    /** This repository's name, as the others are named. */
    own: string;
    /** What to look at, the most telling first. */
    names: SharedName[];
    /** What was read, in words: a name with no other end is only one with none found there. */
    coverage: string;
}

/** A name found on GitHub in more repositories than this is no contract between two. */
const MAX_REPOS = 3;

/** The most names said at once: a longer list is not read. */
const MAX_SAID = 10;

export async function acrossRepositories(input: AcrossInput): Promise<Across | undefined> {
    const cwd = checkoutTop(input.cwd) ?? input.cwd; // a search from a folder inside would see that folder alone
    const origin = originOf(cwd);
    if (!origin || !input.diff.trim()) return undefined;
    const feature = await featureOf({ ...input, cwd });
    if (feature.repos.length === 1 && !input.github) return undefined;
    const followed = await followNames(feature.repos, input.timeoutMs);
    const here = new Set(feature.repos.map(r => r.repo));
    const github = input.github ? await searchGithub(cwd, input.state ?? cwd, origin, followed.open, here, input.github.account, input.exec ?? defaultExec) : undefined;
    const names = [...followed.names, ...onGithub(followed.open, github)];
    if (names.length === 0) return undefined;
    const rank = (n: SharedName) => ['removed', 'unmatched', 'changed', 'new'].indexOf(n.kind);
    return { own: origin.repo, names: names.sort((a, b) => rank(a) - rank(b)), coverage: coverage(feature.repos, followed.unread, origin.repo, github) };
}

/** How long an agent about to finish, or a push, waits for one repository's search. */
const HOOK_MS = 4000;

/**
 * The same, as the review, the push and the check before an agent finishes ask it: only where the team has not turned it
 * off, never in CI (which has this repository alone), and never a reason for any of them to fail.
 */
export async function acrossFor(config: Config, input: Omit<AcrossInput, 'github'> & { github?: boolean; hook?: boolean }): Promise<Across | undefined> {
    if (config.review?.other_repositories === false || isCi(undefined)) return undefined;
    const { github, hook, ...rest } = input;
    const account = config.review?.github_account ?? process.env.RIGOUR_GITHUB_ACCOUNT;
    try {
        return await acrossRepositories({ ...rest, ...(hook ? { timeoutMs: HOOK_MS } : {}), ...(github ? { github: account ? { account } : {} } : {}) });
    } catch {
        return undefined;
    }
}

function onGithub(open: Awaited<ReturnType<typeof followNames>>['open'], github: GithubSearch | undefined): SharedName[] {
    return open.flatMap(o => {
        const ends = github?.found.get(o.name);
        // GitHub cannot say how many repositories it looked in: a name still in use in several is the owner's vocabulary.
        if (!ends || (!o.gone && ends.length > MAX_REPOS)) return [];
        const { file, line, text, to, removed } = o.changed;
        return [{ kind: o.gone ? 'removed' as const : removed ? 'changed' as const : 'new' as const, name: o.name, repo: o.entry.repo, ...(o.entry.branch ? { branch: o.entry.branch } : {}), file, line, text: text.slice(0, 160), ...(to ? { to } : {}), ends }];
    });
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function coverage(repos: Array<{ repo: string; branch?: string }>, unread: Array<{ repo: string }>, own: string, github: GithubSearch | undefined): string {
    const others = new Set(repos.map(r => r.repo).filter(repo => repo !== own));
    const missed = [...new Set(unread.map(r => r.repo))];
    const paired = new Set(repos.filter(r => r.branch && r.repo !== own).map(r => r.repo)).size;
    const parts: string[] = [];
    if (others.size) parts.push(`Read ${plural(others.size, 'repository', 'repositories')} beside this one${paired ? `, ${paired} on this feature's branch` : ''}${paired < others.size ? `${paired ? ' and the rest' : ''} on the default branch as last fetched` : ''}.`);
    if (missed.length) parts.push(`Not read in time: ${missed.join(', ')}.`);
    if (github?.asked.length) parts.push(`Searched GitHub for ${plural(github.asked.length, 'name')} with no other end here: default branches, files under 384 KB, repositories you can see.`);
    if (github?.stopped) parts.push(`${github.stopped}.`);
    return parts.join(' ');
}

const place = (end: Pick<OtherEnd, 'repo' | 'branch' | 'file' | 'line'>): string => `${end.repo}${end.branch ? `@${end.branch}` : ''}/${end.file}${end.line ? `:${end.line}` : ''}`;

/** One name as a line: what happened to it here, and where its other end is. */
function sayName(n: SharedName, own: string): string {
    const at = n.repo === own && !n.branch ? `${n.file}:${n.line}` : place(n);
    const ends = n.ends.slice(0, 3).map(place).join(', ') + (n.ends.length > 3 ? ` and ${plural(n.ends.length - 3, 'more repository', 'more repositories')}` : '');
    switch (n.kind) {
        case 'removed': return `\`${n.name}\` is gone${n.to ? `, now \`${n.to}\`` : ''} (${at}), and is still used in ${ends}`;
        case 'unmatched': return `\`${n.name}\` (${at}): no other end found. The names around it have theirs in ${ends}`;
        case 'changed': return `\`${n.name}\` (${at}) is also used in ${ends}`;
        case 'new': return `\`${n.name}\` (${at}) is new here and already used in ${ends}`;
    }
}

/** What an agent is told as it finishes: only names whose other end this change may have broken or missed. */
export const needsLook = (n: SharedName): boolean => n.kind === 'removed' || n.kind === 'unmatched';

/** The same for a program: every name and its other ends, never the line's text (a line may hold anything). */
export function acrossJson({ names, coverage }: Across): { coverage: string; names: unknown[] } {
    return { coverage, names: names.map(({ kind, name, repo, branch, file, line, to, ends }) => ({ kind, name, repo, ...(branch ? { branch } : {}), file, line, ...(to ? { to } : {}), ends: ends.map(e => ({ repo: e.repo, ...(e.branch ? { branch: e.branch } : {}), file: e.file, ...(e.line ? { line: e.line } : {}) })) })) };
}

/** What an agent is asked to do about it: nothing holds it, and a name can be shared by chance. */
export const ACROSS_ASK = 'For each, look at the other end: change it there too, keep the old name working, or say why nothing breaks. This is advice, and a shared name can be a coincidence. Keep the other repositories\' names and code out of anything public.';

/** The lines, ten at most, with how many were left out and what was read. */
export function acrossLines(across: Across, names = across.names): string[] {
    const left = names.length - MAX_SAID;
    return [...names.slice(0, MAX_SAID).map(n => `- ${sayName(n, across.own)}`), ...(left > 0 ? [`- and ${left} more`] : []), across.coverage];
}
