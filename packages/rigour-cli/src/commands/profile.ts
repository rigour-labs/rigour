/**
 * `rigour profile list|which|add`: one machine, many organizations (core utils/profile.ts).
 */
import chalk from 'chalk';
import path from 'path';
import { expandHome, profileAmbiguity, profileMatch, profilesPath, readProfiles, writeProfiles, type RigourProfile } from '@rigour-labs/core/profile';
import { homeFor, rigourUserDir } from '@rigour-labs/core';

export function profileListCommand(): void {
    const profiles = readProfiles();
    if (profiles.length === 0) return void console.log(chalk.dim(`No profiles (${profilesPath()}). Add one with rigour profile add.`));
    for (const p of profiles) {
        console.log(`${chalk.bold(p.name)}  ${chalk.dim(p.match.join(', '))}`);
        console.log(chalk.dim(`  home: ${p.home ?? '(default)'}${p.team ? `  team: ${p.team.organization}/${p.team.team} as ${p.team.actor}` : '  no team'}${p.githubAccount ? `  github: ${p.githubAccount}` : ''}${p.codexHome ? `  codex home: ${p.codexHome}` : ''}${p.cursorShared ? '  cursor: shared' : ''}`));
    }
}

/** Which profile applies here, and the home Rigour uses (this process applied it at start). */
export function profileWhichCommand(cwd: string): void {
    const ambiguity = profileAmbiguity(cwd);
    const chosen = ambiguity ? process.env.RIGOUR_PROFILE : undefined; // applied by your RIGOUR_PROFILE at start (bin.ts)
    const match = ambiguity ? undefined : profileMatch(cwd);
    if (ambiguity) console.log(chalk.yellow(ambiguity));
    if (chosen) console.log(`${chalk.bold(chosen)} (chosen by your RIGOUR_PROFILE: its home is used, and nothing about this checkout is kept)`);
    else if (match) console.log(`${chalk.bold(match.profile.name)} (matched ${match.pattern}, the most specific pattern for ${cwd})`);
    else if (!ambiguity) console.log(chalk.dim('No profile matches here: Rigour uses its default home.'));
    console.log(chalk.dim(`  home: ${rigourUserDir()}`));
}

/**
 * A new profile's home, as one directory: a home ending in .rigour with no state nested in it is that folder's parent,
 * so the state is that folder itself (user-state.ts homeFor). One with state nested in it (a home from before 6.11.1)
 * is kept as given, where the live state is.
 */
function profileHomeFor(home: string): string {
    const full = path.resolve(expandHome(home));
    return path.basename(full) === '.rigour' ? homeFor(full) : home;
}

export interface ProfileAddOptions {
    match: string;
    home?: string;
    organization?: string;
    team?: string;
    actor?: string;
    repositories?: string;
    databaseUrlCommand?: string;
    githubAccount?: string;
    codexHome?: string;
    cursorShared?: boolean;
}

export function profileAddCommand(name: string, options: ProfileAddOptions): void {
    const list = (value?: string) => (value ?? '').split(',').map(v => v.trim()).filter(Boolean);
    const teamParts = [options.organization, options.team, options.actor];
    if (teamParts.some(Boolean) && !teamParts.every(Boolean)) throw new Error('--organization, --team and --actor go together.');
    // A team's queue, pulled lessons and settings live in the profile's home: without its own, they would be shared.
    if (options.organization && !options.home) throw new Error(`A profile with a team needs its own home, or its team's queue and lessons would be shared with every repository on the default home. Add --home <dir>: rigour profile add ${name} --home <dir> --organization ${options.organization} --team ${options.team} --actor ${options.actor} ...`);
    const profile: RigourProfile = {
        name,
        match: list(options.match),
        ...(options.home ? { home: profileHomeFor(options.home) } : {}),
        ...(options.organization ? {
            team: {
                organization: options.organization, team: options.team!, actor: options.actor!,
                ...(options.repositories ? { repositories: list(options.repositories) } : {}),
                ...(options.databaseUrlCommand ? { databaseUrlCommand: options.databaseUrlCommand } : {}),
            },
        } : {}),
        ...(options.githubAccount ? { githubAccount: options.githubAccount } : {}),
        ...(options.codexHome ? { codexHome: options.codexHome } : {}),
        ...(options.cursorShared ? { cursorShared: true } : {}),
    };
    if (profile.match.length === 0) throw new Error('--match needs at least one path or remote (github.com/acme/*).');
    // Re-adding a profile replaces it where it is: its place in the list is kept.
    const profiles = readProfiles();
    const at = profiles.findIndex(p => p.name === name);
    if (at >= 0) profiles[at] = profile;
    else profiles.push(profile);
    writeProfiles(profiles);
    console.log(chalk.green(`Profile ${name} ${at >= 0 ? 'replaced' : 'added'} in ${profilesPath()}.`));
    if (profile.home) console.log(chalk.dim(`  Its state: ${path.join(homeFor(path.resolve(expandHome(profile.home))), '.rigour')}`));
}
