import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyProfile, appliedProfileHasHome, assertOwnRepository, droppedWrites, hookProfileConflict, profileAmbiguity, hostPath, profileFor, profileMatch, profileMismatch, type RigourProfile } from './profile.js';

let root: string;
const saved = { ...process.env };
const repo = (rel: string, remote?: string) => {
    const dir = path.join(root, rel);
    fs.mkdirSync(dir, { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: dir });
    if (remote) execFileSync('git', ['remote', 'add', 'origin', remote], { cwd: dir });
    return dir;
};

beforeEach(() => { root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'profiles-'))); });
afterEach(() => { process.env = { ...saved }; fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

describe('profiles', () => {
    it('matches a repository by path prefix or by origin remote', () => {
        const byPath = repo('work/acme/api');
        const byRemote = repo('elsewhere/web', 'git@github.com:Acme/web.git');
        const other = repo('personal/tool', 'https://github.com/me/tool');
        const profiles: RigourProfile[] = [
            { name: 'acme-path', match: [path.join(root, 'work/acme')] },
            { name: 'acme-remote', match: ['github.com/acme/*'] },
        ];
        expect(profileFor(path.join(byPath, 'src'), profiles)?.name).toBe('acme-path');
        expect(profileFor(byRemote, profiles)?.name).toBe('acme-remote');
        expect(profileFor(other, profiles)).toBeUndefined();
        expect(profileFor(path.join(root, 'work/acme-evil'), profiles)).toBeUndefined();
        expect(hostPath('https://GitHub.com/Acme/web.git/')).toBe('github.com/acme/web');
    });

    it("applies the profile's home and team, clearing team settings inherited from the shell", () => {
        const dir = repo('work/acme/api');
        delete process.env.RIGOUR_HOME; // no home of your own: the profile chooses it
        process.env.RIGOUR_TEAM_DATABASE_URL = 'postgres://other-org';
        process.env.RIGOUR_ORGANIZATION_ID = 'other-org';
        applyProfile(dir, [{ name: 'acme', match: [path.join(root, 'work/acme')], home: path.join(root, 'acme-home'), githubAccount: 'acme-dev' }]);
        expect(process.env.RIGOUR_HOME).toBe(path.join(root, 'acme-home'));
        expect(process.env.RIGOUR_PROFILE).toBe('acme');
        expect(process.env.RIGOUR_GITHUB_ACCOUNT).toBe('acme-dev');
        expect(process.env.RIGOUR_TEAM_DATABASE_URL).toBeUndefined();
        expect(process.env.RIGOUR_ORGANIZATION_ID).toBeUndefined();

        applyProfile(dir, [{ name: 'acme', match: [dir], team: { organization: 'acme', team: 'web', actor: 'dev', repositories: ['github.com/acme/*'], databaseUrlCommand: 'echo url' } }]);
        expect([process.env.RIGOUR_ORGANIZATION_ID, process.env.RIGOUR_TEAM_REPOSITORIES, process.env.RIGOUR_TEAM_DATABASE_URL_COMMAND]).toEqual(['acme', 'github.com/acme/*', 'echo url']);
    });

    it('leaves a RIGOUR_HOME you set yourself alone: no profile replaces it or brings its team', () => {
        const dir = repo('work/acme/api');
        delete process.env.RIGOUR_PROFILE;
        process.env.RIGOUR_HOME = path.join(root, 'isolated');
        const applied = applyProfile(dir, [{ name: 'acme', match: [path.join(root, 'work/acme')], home: path.join(root, 'acme-home'), team: { organization: 'acme', team: 'web', actor: 'dev' } }]);
        expect(applied).toBeUndefined();
        expect(process.env.RIGOUR_HOME).toBe(path.join(root, 'isolated'));
        expect(process.env.RIGOUR_ORGANIZATION_ID).toBeUndefined();
    });

    it('takes back what an earlier profile set, and only that, before applying the next one or none', () => {
        const acme = repo('work/acme/api');
        const mine = repo('personal/tool');
        const profiles: RigourProfile[] = [
            { name: 'acme', match: [path.join(root, 'work/acme')], home: path.join(root, 'acme-home'), githubAccount: 'acme-dev', team: { organization: 'acme', team: 'web', actor: 'dev' } },
            { name: 'bare', match: [path.join(root, 'bare')] },
        ];
        delete process.env.RIGOUR_HOME;
        delete process.env.RIGOUR_PROFILE;
        process.env.RIGOUR_REVIEW_LESSONS = path.join(root, 'mine.json'); // yours: no profile sets it
        applyProfile(acme, profiles);
        expect(appliedProfileHasHome()).toBe(true);
        expect(applyProfile(mine, profiles)).toBeUndefined();
        for (const name of ['RIGOUR_PROFILE', 'RIGOUR_PROFILE_SET', 'RIGOUR_HOME', 'RIGOUR_ORGANIZATION_ID', 'RIGOUR_GITHUB_ACCOUNT']) expect(process.env[name], name).toBeUndefined();
        expect(process.env.RIGOUR_REVIEW_LESSONS).toBe(path.join(root, 'mine.json'));
        expect(appliedProfileHasHome()).toBeUndefined();
        applyProfile(repo('bare/x'), profiles);
        expect(appliedProfileHasHome()).toBe(false);
    });

    it('tells a hook when the repository it acts on belongs to another profile than the one applied', () => {
        const acme = repo('work/acme/api');
        const mine = repo('personal/tool');
        const profiles: RigourProfile[] = [{ name: 'acme', match: [path.join(root, 'work/acme')] }];
        process.env.RIGOUR_HOME = path.join(root, 'isolated');
        delete process.env.RIGOUR_PROFILE;
        expect(hookProfileConflict(acme, profiles)).toBeNull(); // a home you set turned profiles off
        delete process.env.RIGOUR_HOME;
        expect(hookProfileConflict(acme, profiles)).toContain('belongs to the Rigour profile "acme", but Rigour runs under "(none)" here');
        applyProfile(acme, profiles);
        expect(hookProfileConflict(acme, profiles)).toBeNull();
        expect(hookProfileConflict(mine, profiles)).toContain('runs under "acme"');
    });

    it('keeps nothing about a repository of another profile, and counts what it dropped', () => {
        const acme = repo('work/acme/api');
        const mine = repo('personal/tool');
        const profiles: RigourProfile[] = [{ name: 'acme', match: [path.join(root, 'work/acme')] }];
        process.env.RIGOUR_PROFILES = path.join(root, 'profiles.json');
        fs.writeFileSync(process.env.RIGOUR_PROFILES, JSON.stringify({ profiles }));
        delete process.env.RIGOUR_HOME;
        applyProfile(acme);
        const before = droppedWrites();
        expect(assertOwnRepository(acme)).toBe(true);
        expect(assertOwnRepository(mine)).toBe(false);
        expect(droppedWrites()).toBe(before + 1);
    });

    it('settles a tie by RIGOUR_PROFILE only as a person\'s choice, never as a profile a Rigour process applied', () => {
        const main = repo('work/acme/api');
        const tree = path.join(root, 'work/globex/acme-wt');
        execFileSync('git', ['-C', main, '-c', 'user.email=a@example.com', '-c', 'user.name=a', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'init']);
        execFileSync('git', ['-C', main, 'worktree', 'add', '-q', '-b', 'wt', tree]);
        const profiles: RigourProfile[] = [{ name: 'acme', match: [path.join(root, 'work/acme')] }, { name: 'globex', match: [path.join(root, 'work/globex')] }];
        delete process.env.RIGOUR_PROFILE_SET;
        process.env.RIGOUR_PROFILE = 'acme'; // yours
        expect(profileAmbiguity(tree, profiles)).toBeUndefined();
        expect(hookProfileConflict(tree, profiles)).toContain('equally'); // still never this run's to keep anything about
        process.env.RIGOUR_PROFILE_SET = ''; // applied by a Rigour process (one that set nothing else), and inherited
        expect(profileAmbiguity(tree, profiles)).toContain('equally');
    });

    it('refuses to act for a repository of another profile than the one the process started with', () => {
        const acme = repo('work/acme/api');
        const mine = repo('personal/tool');
        const profiles: RigourProfile[] = [{ name: 'acme', match: [path.join(root, 'work/acme')] }];
        delete process.env.RIGOUR_PROFILE;
        expect(profileMismatch(mine, profiles)).toBeNull();
        expect(profileMismatch(acme, profiles)).toContain('belongs to the Rigour profile "acme"');
        process.env.RIGOUR_PROFILE = 'acme';
        expect(profileMismatch(acme, profiles)).toBeNull();
        expect(profileMismatch(mine, profiles)).toContain('started as "acme"');
    });
});

describe('the most specific profile wins', () => {
    it('over a catch-all listed before it, by path and by remote, and names the winning pattern', () => {
        const api = repo('work/acme/api', 'git@github.com:acme/api.git');
        const web = repo('work/acme/web', 'git@github.com:acme/web.git');
        const profiles: RigourProfile[] = [
            { name: 'catch-all', match: [path.join(root, 'work'), 'github.com/acme/*'] },
            { name: 'api', match: ['github.com/acme/api'] },
            { name: 'web-path', match: [path.join(root, 'work/acme/web')] },
        ];
        expect(profileMatch(api, profiles)).toMatchObject({ profile: { name: 'api' }, pattern: 'github.com/acme/api' });
        expect(profileMatch(web, profiles)).toMatchObject({ profile: { name: 'web-path' }, pattern: path.join(root, 'work/acme/web') });
        expect(profileMatch(repo('work/other'), profiles)).toMatchObject({ profile: { name: 'catch-all' }, pattern: path.join(root, 'work') });
    });

    it('matches an origin on an SSH host alias as the host the alias names', () => {
        const config = path.join(root, 'ssh_config');
        fs.writeFileSync(config, 'Host work-forge\n    HostName forge.example.com\n');
        process.env.RIGOUR_SSH_CONFIG = config;
        const aliased = repo('elsewhere/api', 'git@work-forge:acme/api.git');
        const profiles: RigourProfile[] = [{ name: 'acme', match: ['forge.example.com/acme/*'] }];
        expect(profileMatch(aliased, profiles)).toMatchObject({ profile: { name: 'acme' }, pattern: 'forge.example.com/acme/*' });
    });
});
