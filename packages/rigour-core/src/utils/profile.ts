/**
 * Profiles: one machine, many organizations.
 *
 * A person who works for more than one organization needs Rigour's memory, lessons and team
 * database kept apart per organization, chosen by the repository, not by whichever server or shell
 * happened to start. `~/.rigour/profiles.json` (or RIGOUR_PROFILES) lists profiles; the first whose
 * `match` fits the repository (a path prefix, or an origin remote like `github.com/acme/*`) is
 * applied before the rest of Rigour loads: its home becomes RIGOUR_HOME, and team settings come
 * from the profile alone (any inherited from the shell are cleared, so another organization's team
 * can never apply). A long-running server records the profile it started with, and refuses a call
 * for a repository of another profile instead of answering it with the wrong home.
 *
 * Dependency-free on purpose: it runs before the rest of the package is imported.
 */
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { sshHostName } from './ssh-host.js';

export interface RigourProfile {
    name: string;
    /** Path prefixes (`~/work/acme`) or origin remotes (`github.com/acme/*`). */
    match: string[];
    /** The home whose `.rigour/` holds this profile's state. */
    home?: string;
    team?: {
        organization: string;
        team: string;
        actor: string;
        /** The team's repositories; lessons from any other repository stay local. */
        repositories?: string[];
        /** A command that prints the team database URL (from a keychain, a vault); never stored in the file. */
        databaseUrlCommand?: string;
    };
    /** The GitHub account whose token fetches pull request reviews. */
    githubAccount?: string;
    /** This profile's own Codex home (its login, config.toml, AGENTS.md): the codex judge runs with it as CODEX_HOME. */
    codexHome?: string;
    /**
     * The cursor judge may run under this profile although it reads the person's own Cursor rules, MCP servers and
     * settings: cursor-agent has no switch that gives a profile its own (review/reviewer/judge-isolation.ts).
     */
    cursorShared?: boolean;
}

const TEAM_ENV = ['RIGOUR_ORGANIZATION_ID', 'RIGOUR_TEAM_ID', 'RIGOUR_ACTOR_ID', 'RIGOUR_TEAM_REPOSITORIES', 'RIGOUR_TEAM_DATABASE_URL', 'RIGOUR_TEAM_DATABASE_URL_COMMAND', 'RIGOUR_TEAM_SEMANTIC', 'RIGOUR_TEAM_SYNC_PERSONAL'];

/** Where profiles are listed: always the person's real home, never a profile's. */
export function profilesPath(): string {
    return process.env.RIGOUR_PROFILES || path.join(os.homedir(), '.rigour', 'profiles.json');
}

export function readProfiles(): RigourProfile[] {
    try {
        const parsed = JSON.parse(fs.readFileSync(profilesPath(), 'utf8'));
        return Array.isArray(parsed?.profiles) ? parsed.profiles.filter((p: any) => p && typeof p.name === 'string' && Array.isArray(p.match)) : [];
    } catch {
        return [];
    }
}

export function writeProfiles(profiles: RigourProfile[]): void {
    fs.mkdirSync(path.dirname(profilesPath()), { recursive: true, mode: 0o700 });
    fs.writeFileSync(profilesPath(), JSON.stringify({ profiles }, null, 2) + '\n', { mode: 0o600 });
}

/** The first profile whose match fits `cwd`, by path or by origin remote. */
export function profileFor(cwd: string, profiles: RigourProfile[] = readProfiles()): RigourProfile | undefined {
    return profileMatch(cwd, profiles)?.profile;
}

/**
 * The profile for `cwd` and the pattern that chose it: the most specific matching pattern wins, whatever the order of
 * the list, so a catch-all (`~/work`, `github.com/acme/*`) never takes a repository a narrower profile names. Specific
 * is how close the pattern is to the repository: an exact remote, or the repository's own folder, is 0; each owner or
 * folder level above it adds one; a folder inside the repository is closer still. On a tie between patterns of the
 * same kind, the earlier profile; a tie between different profiles through different things (the checkout's folder,
 * its main checkout's, its remote) picks none (profileAmbiguity), unless RIGOUR_PROFILE names one of them.
 */
export function profileMatch(cwd: string, profiles: RigourProfile[] = readProfiles()): { profile: RigourProfile; pattern: string } | undefined {
    return decide(cwd, profiles).match;
}

/** Why no profile applies to `cwd` although several match it equally (see profileMatch); undefined otherwise. */
export function profileAmbiguity(cwd: string, profiles: RigourProfile[] = readProfiles()): string | undefined {
    return decide(cwd, profiles).ambiguity;
}

type Source = 'its folder' | "its main checkout's folder" | 'its remote';
interface Candidate { profile: RigourProfile; pattern: string; distance: number; source: Source }

/**
 * `honourChoice`: a tie may be settled by RIGOUR_PROFILE, as a person's choice: only when no profile set it (no
 * RIGOUR_PROFILE_SET; one a Rigour process applied, and a child inherited, is never a choice), and only for which profile
 * a run applies. Whether this run may act for, or keep anything about, a checkout never takes a choice: a tie is a conflict.
 */
function decide(cwd: string, profiles: RigourProfile[], honourChoice = process.env[APPLIED_ENV] === undefined): { match?: { profile: RigourProfile; pattern: string }; ambiguity?: string } {
    const found = candidates(cwd, profiles);
    if (found.length === 0) return {};
    const closest = Math.min(...found.map(c => c.distance));
    const tied = found.filter(c => c.distance === closest);
    const first = tied[0];
    const rival = tied.find(c => c.profile.name !== first.profile.name && c.source !== first.source);
    const pick = (c: Candidate) => ({ match: { profile: c.profile, pattern: c.pattern } });
    if (!rival) return pick(first);
    const chosen = honourChoice ? tied.find(c => c.profile.name === process.env.RIGOUR_PROFILE) : undefined;
    if (chosen) return pick(chosen);
    const named = [...new Map(tied.map(c => [c.profile.name, c])).values()].map(c => `"${c.profile.name}" (${c.source}: ${c.pattern})`);
    return { ambiguity: `${cwd} matches the Rigour profiles ${named.join(' and ')} equally, so Rigour applies none of them. Move the checkout, make one profile's match more specific, or set RIGOUR_PROFILE to the profile whose home a run there uses; even then Rigour keeps nothing about it.` };
}

/**
 * Every profile pattern that fits `cwd`: by origin remote, by this checkout's folder, and for a git worktree by its main
 * checkout's folder too, so a worktree made outside the folder a profile names (a temp folder, an agent's own) is still
 * that repository's. In list order.
 */
function candidates(cwd: string, profiles: RigourProfile[]): Candidate[] {
    if (profiles.length === 0) return [];
    const remote = resolvedRemote(originRemote(cwd), profiles);
    const where = real(cwd);
    const places: Array<{ where: string; top: number; source: Source }> = [{ where, top: depth(repositoryTop(cwd) ?? where), source: 'its folder' }];
    const main = mainCheckout(cwd);
    if (main && main !== where) places.push({ where: main, top: depth(main), source: "its main checkout's folder" });
    const found: Candidate[] = [];
    for (const profile of profiles) {
        for (const pattern of profile.match) {
            if (isRemotePattern(pattern)) {
                if (!remote || !remoteMatches(remote, pattern)) continue;
                const want = hostPath(pattern);
                found.push({ profile, pattern, source: 'its remote', distance: depth(remote) - depth(want.endsWith('/*') ? want.slice(0, -2) : want) });
                continue;
            }
            const target = real(expandHome(pattern));
            const inside = places.filter(place => isInside(place.where, target)).map(place => ({ ...place, distance: place.top - depth(target) }));
            if (inside.length === 0) continue;
            const nearest = inside.reduce((a, b) => (b.distance < a.distance ? b : a));
            found.push({ profile, pattern, source: nearest.source, distance: nearest.distance });
        }
    }
    return found;
}

/** The variables the applied profile set (comma separated), so a later application can take back exactly those. */
const APPLIED_ENV = 'RIGOUR_PROFILE_SET';
/** What a profile can set, taken back when an older process applied one without recording what it set. */
const PROFILE_ENV = ['RIGOUR_HOME', ...TEAM_ENV, 'RIGOUR_GITHUB_ACCOUNT'];

/**
 * Apply the profile for `cwd` to this process's environment; returns it, or undefined when none matches.
 * A RIGOUR_HOME you set yourself (not one a profile set: RIGOUR_PROFILE is unset) is a home you chose, so
 * no profile replaces it or brings its team: an isolated run stays isolated. What a profile applied earlier (in this
 * process, or in the Rigour process this one was started from) is taken back first, so a repository of no profile, or
 * of another, never runs with that profile's home, team or GitHub account.
 */
export function applyProfile(cwd: string, profiles?: RigourProfile[]): RigourProfile | undefined {
    if (process.env.RIGOUR_HOME && !process.env.RIGOUR_PROFILE) return undefined;
    const profile = profileFor(cwd, profiles);
    takeBackAppliedProfile();
    if (!profile) return undefined;
    const set: Record<string, string> = {};
    if (profile.home) set.RIGOUR_HOME = expandHome(profile.home);
    for (const name of TEAM_ENV) delete process.env[name];
    if (profile.team) {
        set.RIGOUR_ORGANIZATION_ID = profile.team.organization;
        set.RIGOUR_TEAM_ID = profile.team.team;
        set.RIGOUR_ACTOR_ID = profile.team.actor;
        if (profile.team.repositories?.length) set.RIGOUR_TEAM_REPOSITORIES = profile.team.repositories.join(',');
        if (profile.team.databaseUrlCommand) set.RIGOUR_TEAM_DATABASE_URL_COMMAND = profile.team.databaseUrlCommand;
    }
    if (profile.githubAccount) set.RIGOUR_GITHUB_ACCOUNT = profile.githubAccount;
    Object.assign(process.env, set, { RIGOUR_PROFILE: profile.name, [APPLIED_ENV]: Object.keys(set).join(',') });
    return profile;
}

/** Takes back what an applied profile set (RIGOUR_PROFILE and its record); a value you set yourself is never touched. */
function takeBackAppliedProfile(): void {
    if (!process.env.RIGOUR_PROFILE) return;
    const recorded = process.env[APPLIED_ENV];
    for (const name of recorded === undefined ? PROFILE_ENV : recorded.split(',').filter(Boolean)) delete process.env[name];
    delete process.env.RIGOUR_PROFILE;
    delete process.env[APPLIED_ENV];
}

/**
 * Whether the profile this process applied gave it a home of its own; undefined when no profile applied. A profile
 * without one shares the default home, whose team settings (team.json) are not the profile's (team-store.ts).
 */
export function appliedProfileHasHome(): boolean | undefined {
    if (!process.env.RIGOUR_PROFILE) return undefined;
    const recorded = process.env[APPLIED_ENV];
    return recorded === undefined ? !!process.env.RIGOUR_HOME : recorded.split(',').includes('RIGOUR_HOME');
}

/**
 * The profile this process applied at start (RIGOUR_PROFILE), or undefined when none did. A profile named there but
 * gone from the list is still a profile, with nothing of its own: never read as "no profile".
 */
export function appliedProfile(profiles: RigourProfile[] = readProfiles()): RigourProfile | undefined {
    const name = process.env.RIGOUR_PROFILE;
    if (!name) return undefined;
    return profiles.find(profile => profile.name === name) ?? { name, match: [] };
}

/**
 * This process's environment for a child that must keep its Rigour home wherever it starts: the home made explicit,
 * with no RIGOUR_PROFILE, which is a home chosen for the run that no profile replaces (applyProfile). For a child
 * started in a folder another profile matches, such as doctor's scratch clone in the temp folder: without this it
 * would apply that profile, with its home and team.
 */
export function pinnedHomeEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
    const { RIGOUR_PROFILE: _applied, [APPLIED_ENV]: _set, ...rest } = env;
    return { ...rest, RIGOUR_HOME: env.RIGOUR_HOME || os.homedir() };
}

/** Why this process must not act for `cwd` (it belongs to another profile than the one applied at start), or null. */
export function profileMismatch(cwd: string, profiles?: RigourProfile[]): string | null {
    const { match, ambiguity } = decide(cwd, profiles ?? readProfiles(), false);
    if (ambiguity) return `Refusing so one profile's memory and team never reach another: ${ambiguity}`;
    const belongs = match?.profile.name;
    const running = process.env.RIGOUR_PROFILE;
    if (belongs === running) return null;
    return `This repository belongs to the Rigour profile "${belongs ?? '(none)'}", but this server started as "${running ?? '(none)'}". `
        + 'Refusing so one profile\'s memory and team never reach another: start Rigour from this repository (or with RIGOUR_CWD set to it).';
}

/** Why `rigour team configure` refuses under a profile without a home of its own: its team.json would be the default home's. */
export function homelessProfileTeamNote(): string {
    const name = process.env.RIGOUR_PROFILE;
    return `This repository's Rigour profile "${name}" has no home of its own, so a team saved here would apply to every repository on the default home. `
        + `Give the profile its own home (rigour profile add ${name} --home <dir>, with its other settings), or its team (--organization, --team, --actor, --database-url-command).`;
}

/**
 * Why a hook must not act for `cwd`: the repository belongs to another profile than the one this process applied, so
 * the state it would read is another profile's; null when they agree, or when a RIGOUR_HOME you set turned profiles off.
 * The CLI applies the profile of the hook's repository before anything loads (bin.ts); this catches a hook whose
 * payload names a repository other than that one.
 */
export function hookProfileConflict(cwd: string, profiles?: RigourProfile[]): string | null {
    if (process.env.RIGOUR_HOME && !process.env.RIGOUR_PROFILE) return null;
    const { match, ambiguity } = decide(cwd, profiles ?? readProfiles(), false);
    if (ambiguity) return `Rigour skipped this: ${ambiguity}`;
    const belongs = match?.profile.name;
    const running = process.env.RIGOUR_PROFILE;
    if (belongs === running) return null;
    return `Rigour skipped this: ${cwd} belongs to the Rigour profile "${belongs ?? '(none)'}", but Rigour runs under "${running ?? '(none)'}" here. Run Rigour, or the agent, from that repository so its own profile applies.`;
}

const own = new Map<string, boolean>();
let dropped = 0;

/**
 * The guard at every place Rigour keeps something about a repository (its local store rows, its per-repository state,
 * its .rigour folder's records, the team queue): true when `root` belongs to the profile this process applied (or both
 * to none, or a RIGOUR_HOME you set turned profiles off). Otherwise the caller drops the write; this counts it
 * (droppedWrites) and, with RIGOUR_DEBUG set, says so. A checkout profiles claim equally is never this run's.
 */
export function assertOwnRepository(root: string): boolean {
    const key = [real(root), process.env.RIGOUR_PROFILE ?? '', process.env.RIGOUR_HOME ?? '', profilesPath()].join('\u0000');
    if (!own.has(key)) own.set(key, hookProfileConflict(root) === null);
    if (own.get(key)) return true;
    dropped++;
    if (process.env.RIGOUR_DEBUG) process.stderr.write(`[rigour debug] not kept: ${root} is not this run's profile's repository\n`);
    return false;
}

/** How many writes assertOwnRepository dropped in this process. */
export function droppedWrites(): number {
    return dropped;
}

/**
 * The requested paths (relative to `base`) that are in a repository `reasonFor` says this process must not act for, each
 * with that reason: one git call per folder, one judgement per repository.
 */
export function foreignPaths(base: string, paths: string[], reasonFor: (root: string) => string | null = hookProfileConflict): Array<{ path: string; reason: string }> {
    const roots = new Map<string, string>();
    const reasons = new Map<string, string | null>();
    const foreign: Array<{ path: string; reason: string }> = [];
    for (const requested of paths) {
        const dir = existingFolder(realFile(path.resolve(base, requested))); // a link into another repository is that repository's
        if (!roots.has(dir)) roots.set(dir, repositoryTop(dir) ?? dir);
        const root = roots.get(dir)!;
        if (!reasons.has(root)) reasons.set(root, reasonFor(root));
        const reason = reasons.get(root);
        if (reason) foreign.push({ path: requested, reason });
    }
    return foreign;
}

/** The file a path names, through any symlink; the path itself when it does not exist (yet). */
function realFile(target: string): string {
    try {
        return fs.realpathSync.native(target);
    } catch {
        return real(target);
    }
}

/** The path if it is a folder, else its nearest existing folder. */
function existingFolder(target: string): string {
    let dir = target;
    while (!(fs.existsSync(dir) && fs.statSync(dir).isDirectory()) && path.dirname(dir) !== dir) dir = path.dirname(dir);
    return dir;
}

function isRemotePattern(entry: string): boolean {
    return /^[a-z0-9.-]+\.[a-z]{2,}\//i.test(entry.replace(/^[a-z]+:\/\//i, ''));
}

function remoteMatches(remote: string, pattern: string): boolean {
    const want = hostPath(pattern);
    return want.endsWith('/*') ? remote.startsWith(want.slice(0, -1)) : remote === want;
}

/** `git@github.com:acme/api.git` and `https://github.com/acme/api` both become `github.com/acme/api`. */
export function hostPath(remote: string): string {
    return remote.trim().toLowerCase()
        .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
        .replace(/^[^@/]+@/, '')
        .replace(/^([^/:]+):(?!\d)/, '$1/')
        .replace(/\/+$/, '')
        .replace(/\.git$/, '');
}

/**
 * The origin as profiles compare it: a host no profile's remote pattern names may be an SSH alias
 * (`git@work-github:acme/api`), compared as the host it names in the ssh config (ssh-host.ts).
 */
function resolvedRemote(remote: string | undefined, profiles: RigourProfile[]): string | undefined {
    if (!remote) return undefined;
    const [host, ...rest] = remote.split('/');
    const named = new Set(profiles.flatMap(profile => profile.match.filter(isRemotePattern).map(entry => hostPath(entry).split('/')[0])));
    return named.has(host) ? remote : [sshHostName(host) ?? host, ...rest].join('/');
}

function depth(location: string): number {
    return location.split(/[\\/]+/).filter(Boolean).length;
}

function repositoryTop(cwd: string): string | undefined {
    const result = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8' });
    return result.status === 0 ? real(result.stdout.trim()) : undefined;
}

/**
 * A git worktree's main checkout (the folder holding the shared git directory), or undefined for a main checkout itself,
 * a bare repository or outside git. Bounded, and with no fsmonitor, as it runs before every command.
 */
function mainCheckout(cwd: string): string | undefined {
    const result = spawnSync('git', ['-c', 'core.fsmonitor=false', 'rev-parse', '--path-format=absolute', '--git-common-dir', '--git-dir'], { cwd, encoding: 'utf8', timeout: 5000 });
    if (result.status !== 0) return undefined;
    const [common, own] = result.stdout.trim().split('\n').map(line => real(line.trim()));
    if (!common || common === own || path.basename(common) !== '.git') return undefined;
    return path.dirname(common);
}

function originRemote(cwd: string): string | undefined {
    const result = spawnSync('git', ['config', '--get', 'remote.origin.url'], { cwd, encoding: 'utf8' });
    return result.status === 0 && result.stdout.trim() ? hostPath(result.stdout) : undefined;
}

/** A path with a leading `~` made absolute. */
export function expandHome(entry: string): string {
    return entry.replace(/^~(?=$|[\\/])/, os.homedir());
}

/** The real path; for a path that does not exist yet, its nearest existing parent's real path plus the rest. */
function real(dir: string): string {
    const absolute = path.resolve(dir);
    try {
        return fs.realpathSync.native(absolute);
    } catch {
        const parent = path.dirname(absolute);
        return parent === absolute ? absolute : path.join(real(parent), path.basename(absolute));
    }
}

function isInside(child: string, parent: string): boolean {
    const relative = path.relative(parent, child);
    return relative === '' || (!!relative && !relative.startsWith('..') && !path.isAbsolute(relative));
}
