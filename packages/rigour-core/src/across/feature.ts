/**
 * The branches that make one feature: this one, and in every repository beside it the branch of the same name or with the
 * same ticket in its name or its commits. A gap between repositories sits between those branches, so they are read
 * together. People also name each repository's branch as they please: a review looks through the same author's other recent
 * branches too, and takes one that brings in the same names. A repository with no such branch is read as its default branch
 * was last fetched.
 */
import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { diffFromGit, diffOfCommits, git } from '../review/git-diff.js';
import { gitCommandLine, gitEnvironment } from '../review/reviewer/api-judge-git.js';
import { changedNames } from './changed-names.js';
import type { FeatureRepo } from './follow.js';
import { endsOf } from './search.js';
import { checkedOutAt, originOf, siblingsOf, type Checkout } from './siblings.js';

/** What this repository changes: its diff, and the commit it is measured from. */
export interface OwnChange { cwd: string; diff: string; base?: string; /** Its branch, where the checkout is detached from it. */ branch?: string }

export interface Feature { repos: FeatureRepo[]; tickets: string[] }

/** A ticket as trackers write one; what only looks like one is a standard or an encoding. */
const TICKET = /\b[A-Za-z][A-Za-z0-9]{1,9}-\d{1,6}\b/g;
const NOT_TICKETS = /^(?:UTF|SHA|MD|ISO|RFC|CVE|CWE|HTTP|TLS|AES|RSA|ES|ECMA|PEP|GPT|BASE|ARM|X|V|W|P|TOP|STEP|PART|PHASE|WEEK|DAY|V\d+|RC|BETA|ALPHA|NODE|PYTHON|PY|WAVE|TASK|FIX|FEAT|PR|ISSUE|GH|TEST|AGENT|BATCH|ROUND|DEPENDABOT|RENOVATE)-/;
/** Branches everyone has: sharing one says nothing. */
const SHARED_BRANCHES = new Set(['main', 'master', 'trunk', 'develop', 'development', 'next', 'dev', 'staging', 'production', 'release', 'gh-pages', 'test']);
/** How old a branch may be and still be part of what is being built. */
const RECENT = '120.days';
/** The most branches of one repository, and of a feature: past it the ticket is an epic, not a change. */
const MAX_BRANCHES = 6;
/** An author's branches looked through for the same names: how recent, how many of a repository, and of how many lines. */
const AUTHOR_DAYS = 45;
const AUTHOR_BRANCHES = 8;
const LOOK_MS = 10_000;
const DEFAULTS = ['refs/remotes/origin/main', 'refs/remotes/origin/master', 'refs/heads/main', 'refs/heads/master'];
const GIT_MS = 5000;

function ticketsIn(text: string): string[] {
    return [...new Set((text.match(TICKET) ?? []).map(t => t.toUpperCase()).filter(t => !NOT_TICKETS.test(t)))];
}

/** Everything the feature is made of, as it reads now; this checkout alone when no other repository of its owner is beside it. */
export async function featureOf(own: OwnChange, wide = false): Promise<Feature> {
    const origin = originOf(own.cwd);
    const branch = own.branch ?? tryGit(own.cwd, ['symbolic-ref', '--short', '-q', 'HEAD']);
    const named = branch && !SHARED_BRANCHES.has(branch) ? branch : undefined;
    const siblings = siblingsOf(own.cwd, named);
    const said = own.base ? tryGit(own.cwd, ['log', '--format=%s%n%b', '-n', '200', `${own.base}..HEAD`]) ?? '' : '';
    // A branch says its ticket in either case; a sentence only in capitals.
    const tickets = [...new Set([...ticketsIn(named ?? ''), ...ticketsIn((said.match(/\b[A-Z][A-Z0-9]{1,9}-\d{1,6}\b/g) ?? []).join(' '))])].slice(0, 5);
    const repo = origin?.repo ?? path.basename(own.cwd);
    const mine: FeatureRepo = { repo, place: { dir: own.cwd }, diff: own.diff };
    const authors = wide && named && own.base ? authorsOf(own.cwd, own.base) : new Set<string>();
    const brought = authors.size ? namesBroughtIn(own.diff) : [];
    const others = await Promise.all([{ repo, dir: own.cwd }, ...siblings].map(async (checkout, i) => {
        const main = defaultRef(checkout.dir);
        const same = named || tickets.length ? await branchesOf(checkout.dir, main, named, tickets) : [];
        const paired = same.length || i === 0 || !main || !brought.length ? same : await branchesSharing(checkout.dir, main, authors, brought, own);
        const read = paired.filter(ref => i > 0 || shortName(ref) !== branch).flatMap(ref => branchRepo(checkout, ref, main));
        return i > 0 && read.length === 0 ? [{ repo: checkout.repo, place: { dir: checkout.dir, ref: main ?? 'HEAD' } }] : read;
    }));
    return { repos: [mine, ...others.flat()], tickets };
}

const shortName = (ref: string): string => ref.replace(/^refs\/(?:heads|remotes\/origin)\//, '');

export function defaultRef(dir: string): string | undefined {
    const head = tryGit(dir, ['symbolic-ref', '-q', 'refs/remotes/origin/HEAD']);
    return [...(head ? [head] : []), ...DEFAULTS].find(ref => tryGit(dir, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]) !== undefined);
}

/** The branches of the feature in a repository, not merged yet: by this branch's name, else by a ticket in a name or a commit. */
async function branchesOf(dir: string, main: string | undefined, named: string | undefined, tickets: string[]): Promise<string[]> {
    if (!main) return [];
    const format = ['for-each-ref', '--sort=-committerdate', '--format=%(refname)'];
    // The branch of the same name counts before its first commit: the work may only be on disk.
    const same = named ? [`refs/heads/${named}`, `refs/remotes/origin/${named}`] : [];
    const listed = await Promise.all([...(same.length ? [quietGit(dir, [...format, ...same])] : []), quietGit(dir, [...format, '--no-merged', main, 'refs/heads', 'refs/remotes/origin'])]);
    const refs = [...new Set(listed.join('\n').split('\n'))].filter(ref => ref && !SHARED_BRANCHES.has(shortName(ref)) && shortName(ref) !== 'HEAD');
    const picked = refs.filter(ref => shortName(ref) === named || ticketsIn(shortName(ref)).some(t => tickets.includes(t)));
    if (tickets.length) {
        // %S: the branch git reached the commit from, without its `refs/heads/` or `refs/remotes/`.
        const said = await quietGit(dir, ['log', '--format=%S', '--no-merges', `--since=${RECENT}`, '-E', ...tickets.map(t => `--grep=(^|[^A-Za-z0-9])${t}([^0-9]|$)`), '--branches', '--remotes=origin', '--not', main]);
        const from = new Set(said.split('\n'));
        picked.push(...refs.filter(ref => from.has(ref.replace(/^refs\/(?:heads|remotes)\//, '')) || from.has(ref)));
    }
    // The newest of a branch's own copy and the one that was fetched.
    const once = new Map<string, string>();
    for (const ref of refs) if (picked.includes(ref) && !once.has(shortName(ref))) once.set(shortName(ref), ref);
    return [...once.values()].slice(0, MAX_BRANCHES);
}

/** Who wrote this branch's own commits, by address and by name: an address can differ between repositories. */
function authorsOf(dir: string, base: string): Set<string> {
    return new Set((tryGit(dir, ['log', '--no-merges', '--format=%ae%n%an', '-n', '200', `${base}..HEAD`]) ?? '').toLowerCase().split('\n').filter(Boolean));
}

/** The names a diff adds and does not only move, sure of what they are: what another branch of the same work would share. */
const namesBroughtIn = (diff: string): string[] => changedNames(diff).filter(n => n.added && !n.removed && n.sure && n.as !== 'column').map(n => n.name);

/**
 * The author's other branches in a repository that bring in the same names as this change. Two such names pair them when the
 * name is new to one of the two repositories, one is enough when it is new to both: what either already had says nothing.
 */
async function branchesSharing(dir: string, main: string, authors: Set<string>, brought: string[], own: OwnChange): Promise<string[]> {
    const listed = await quietGit(dir, ['for-each-ref', '--sort=-committerdate', '--format=%(refname)%09%(authoremail:trim)%09%(authorname)%09%(committerdate:unix)', '--no-merged', main, 'refs/heads', 'refs/remotes/origin']);
    const since = Date.now() / 1000 - AUTHOR_DAYS * 86400;
    const once = new Map<string, string>();
    for (const row of listed.split('\n')) {
        const [ref, email, name, at] = row.split('\t');
        if (!ref || Number(at) < since || SHARED_BRANCHES.has(shortName(ref)) || shortName(ref) === 'HEAD' || once.has(shortName(ref))) continue;
        if (authors.has(email.toLowerCase()) || authors.has(name.toLowerCase())) once.set(shortName(ref), ref);
    }
    const mine = new Set(brought);
    const found: string[] = [];
    for (const ref of [...once.values()].slice(0, AUTHOR_BRANCHES)) {
        const diff = await quietGit(dir, ['diff', '--no-ext-diff', '--no-color', `${main}...${ref}`]);
        const shared = namesBroughtIn(diff).filter(name => mine.has(name));
        if (!shared.length) continue;
        const [here, there] = await Promise.all([endsOf({ dir: own.cwd, ref: own.base }, shared, LOOK_MS), endsOf({ dir, ref: main }, shared, LOOK_MS)]);
        if (!here || !there) continue;
        const score = shared.reduce((sum, name) => sum + Number(!here.has(name)) + Number(!there.has(name)), 0);
        if (score >= 2) found.push(ref);
    }
    return found.slice(0, MAX_BRANCHES);
}

/** A branch as the feature reads it: the files on disk where it is checked out (work not committed is part of it), else its commit. */
function branchRepo(checkout: Checkout, ref: string, main: string | undefined): FeatureRepo[] {
    try {
        const folder = checkedOutAt(checkout.dir, shortName(ref));
        // A clone made without its files has a branch and nothing on disk: that is not a change that deletes them all.
        const open = folder && fs.readdirSync(folder).some(name => name !== '.git') ? folder : undefined;
        // Where what was fetched is newer than the checkout, the files on disk are the newest only when they hold work not committed.
        const at = open && (ref.startsWith('refs/heads/') || tryGit(open, ['--no-optional-locks', 'status', '--porcelain'])) ? open : undefined;
        const base = main ? git(checkout.dir, ['merge-base', main, ref]).trim() : undefined;
        if (!base) return [];
        const diff = at ? diffFromGit(at, { mode: 'since', commit: base }) : diffOfCommits(checkout.dir, `${base}..${ref}`);
        return [{ repo: checkout.repo, branch: shortName(ref), place: at ? { dir: at } : { dir: checkout.dir, ref }, diff }];
    } catch {
        return []; // a branch git cannot read is not searched: the default branch is, and the coverage line says so
    }
}

function tryGit(dir: string, args: string[]): string | undefined {
    try {
        return git(dir, args).trim() || undefined;
    } catch {
        return undefined;
    }
}

/** What git prints, '' when it fails or takes too long. */
function quietGit(cwd: string, args: string[]): Promise<string> {
    return new Promise(resolve => {
        const child = spawn('git', gitCommandLine(args), { cwd, env: gitEnvironment(), stdio: ['ignore', 'pipe', 'ignore'], timeout: GIT_MS });
        let out = '';
        child.stdout.setEncoding('utf8').on('data', chunk => { out += chunk; });
        child.on('error', () => resolve(''));
        child.on('close', code => resolve(code === 0 ? out : ''));
    });
}
