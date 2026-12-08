/**
 * Team settings (database URL, organization, team, actor) and the environment's precedence over profiles, on a machine
 * with two organizations' profiles (see profile-isolation.test.ts for the machine). A profile's database URL command
 * writes a line to a log each time it runs, so which organization's credentials a run fetched is on record; the URLs
 * point at nothing (the team database itself is covered by profile-isolation.pg.test.ts).
 */
import fs from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { coreUrl, Machine } from './test/profile-machine.js';

let m: Machine;
let acme: string;
let globex: string;
let plain: string;
const homes = { acme: '', globex: '' };
const log = (org: string) => m.at(`${org}-credentials.log`);
const fetched = (org: string) => (fs.existsSync(log(org)) ? fs.readFileSync(log(org), 'utf8').split('\n').filter(Boolean) : []);

/** The team settings a run in `cwd` resolves, through core's loader. */
function team(cwd: string, env: Record<string, string> = {}): { org: string; team: string; actor: string; url: string } | null {
    return m.script(cwd, `
        const c = await (await import(${JSON.stringify(coreUrl)})).loadTeamConfiguration();
        return c && { org: c.organizationId, team: c.teamId, actor: c.actorId, url: c.databaseUrl };
    `, env);
}

/**
 * A profile's database URL command: logs which repository asked (the folder Rigour ran it in), then prints the
 * organization's URL. Written in Node, so the same command runs under sh and under cmd.exe (Windows runs it there).
 */
const urlCommand = (org: string) => {
    const script = `const fs = require('fs'); fs.appendFileSync('${log(org).split(path.sep).join('/')}', fs.realpathSync.native(process.cwd()) + String.fromCharCode(10)); console.log('postgresql://dev@127.0.0.1:9/${org}')`;
    return `"${process.execPath}" -e "${script}"`;
};

beforeEach(() => {
    m = new Machine();
    acme = m.repo('work/acme/api', 'https://github.com/acme/api');
    globex = m.repo('work/globex/api', 'https://github.com/globex/api');
    plain = m.repo('work/plain');
    homes.acme = m.at('homes', 'acme');
    homes.globex = m.at('homes', 'globex');
    m.profiles([
        { name: 'acme', match: ['github.com/acme/*'], home: homes.acme, team: { organization: 'acme', team: 'web', actor: 'dev-a', repositories: ['github.com/acme/*'], databaseUrlCommand: urlCommand('acme') } },
        { name: 'globex', match: ['github.com/globex/*'], home: homes.globex, team: { organization: 'globex', team: 'core', actor: 'dev-g', databaseUrlCommand: urlCommand('globex') } },
    ]);
});
afterEach(() => m.remove());

/** The settings a shell carries for another organization (here: a third one), which a profile must never apply. */
const SHELL_TEAM = { RIGOUR_ORGANIZATION_ID: 'initech', RIGOUR_TEAM_ID: 'ops', RIGOUR_ACTOR_ID: 'dev-i', RIGOUR_TEAM_DATABASE_URL: 'postgresql://dev@127.0.0.1:9/initech' };

describe("a profile's team settings", () => {
    it("are the only ones a repository of that profile uses: never the other profile's, the shell's or the default home's", () => {
        // The default home has a team configured (rigour team configure, before profiles), for a third organization.
        fs.mkdirSync(path.join(m.home, '.rigour'));
        fs.writeFileSync(path.join(m.home, '.rigour', 'team.json'), JSON.stringify({ organizationId: 'initech', teamId: 'ops', actorId: 'dev-i', databaseUrl: SHELL_TEAM.RIGOUR_TEAM_DATABASE_URL }));
        expect(team(acme, SHELL_TEAM)).toEqual({ org: 'acme', team: 'web', actor: 'dev-a', url: 'postgresql://dev@127.0.0.1:9/acme' });
        expect(team(globex, SHELL_TEAM)).toEqual({ org: 'globex', team: 'core', actor: 'dev-g', url: 'postgresql://dev@127.0.0.1:9/globex' });
        // Each organization's credentials were fetched only for its own repositories.
        expect(fetched('acme')).toEqual([acme]);
        expect(fetched('globex')).toEqual([globex]);
    });

    it("fall back to the URL saved in the profile's own home, never in another's", () => {
        // `rigour team configure` run in acme's repository saved acme's URL in acme's home; acme's command now fails.
        fs.mkdirSync(path.join(homes.acme, '.rigour'), { recursive: true });
        fs.writeFileSync(path.join(homes.acme, '.rigour', 'team.json'), JSON.stringify({ organizationId: 'acme', teamId: 'web', actorId: 'dev-a', databaseUrl: 'postgresql://dev@127.0.0.1:9/acme-saved' }));
        m.profiles([
            { name: 'acme', match: ['github.com/acme/*'], home: homes.acme, team: { organization: 'acme', team: 'web', actor: 'dev-a', databaseUrlCommand: 'exit 1' } },
            { name: 'globex', match: ['github.com/globex/*'], home: homes.globex, team: { organization: 'globex', team: 'core', actor: 'dev-g', databaseUrlCommand: 'exit 1' } },
        ]);
        expect(team(acme)?.url).toBe('postgresql://dev@127.0.0.1:9/acme-saved');
        expect(team(globex)).toBeNull();
    });

    it("are never fetched by a `rigour team sync` in another profile's repository", () => {
        for (const repo of [acme, globex, plain]) m.rigour(repo, ['team', 'sync']);
        expect(fetched('acme')).toEqual([acme]);
        expect(fetched('globex')).toEqual([globex]);
    });
});

describe('a repository no profile matches', () => {
    it("uses the default home and the shell's team settings, as without profiles; never a profile's", () => {
        expect(m.rigour(plain, ['profile', 'which'])).toContain(`home: ${path.join(m.home, '.rigour')}`);
        expect(team(plain)).toBeNull();
        expect(team(plain, SHELL_TEAM)?.org).toBe('initech');
        expect(fetched('acme')).toEqual([]);
        expect(fetched('globex')).toEqual([]);
    });

    it("uses the default home even when Rigour is started from a process of another profile's", () => {
        // A child of a Rigour process that applied acme's profile inherits RIGOUR_PROFILE and RIGOUR_HOME from it.
        const inherited = { RIGOUR_PROFILE: 'acme', RIGOUR_HOME: homes.acme, RIGOUR_ORGANIZATION_ID: 'acme', RIGOUR_TEAM_ID: 'web', RIGOUR_ACTOR_ID: 'dev-a', RIGOUR_TEAM_DATABASE_URL_COMMAND: urlCommand('acme') };
        expect(m.rigour(globex, ['profile', 'which'], { env: inherited })).toContain(`home: ${path.join(homes.globex, '.rigour')}`);
        expect(team(globex, inherited)?.org).toBe('globex');
        expect(m.rigour(plain, ['profile', 'which'], { env: inherited })).toContain(`home: ${path.join(m.home, '.rigour')}`);
        expect(team(plain, inherited)).toBeNull();
        expect(fetched('acme')).toEqual([]);
    });
});

describe("what a profile sets for one run, in a Rigour process started from another profile's", () => {
    /** Each variable as `rigour` sees it in `cwd` once its profile is applied. */
    const seen = (cwd: string, env: Record<string, string>) => m.script(cwd, `return { github: process.env.RIGOUR_GITHUB_ACCOUNT ?? null, lessons: process.env.RIGOUR_REVIEW_LESSONS ?? null, home: process.env.RIGOUR_HOME ?? null };`, env);

    it("is taken back where no profile, or one that sets none, applies; a value you set yourself stays", () => {
        m.profiles([
            { name: 'acme', match: ['github.com/acme/*'], home: homes.acme, githubAccount: 'dev-acme' },
            { name: 'globex', match: ['github.com/globex/*'], home: homes.globex },
        ]);
        expect(seen(acme, {}).github).toBe('dev-acme');
        // What acme's profile set, as a child of a Rigour process under acme inherits it (with the record of what it set).
        const inherited = { RIGOUR_PROFILE: 'acme', RIGOUR_PROFILE_SET: 'RIGOUR_HOME,RIGOUR_GITHUB_ACCOUNT', RIGOUR_HOME: homes.acme, RIGOUR_GITHUB_ACCOUNT: 'dev-acme' };
        expect(seen(globex, inherited)).toEqual({ github: null, lessons: null, home: homes.globex });
        expect(seen(plain, inherited)).toEqual({ github: null, lessons: null, home: null });
        // Your own shell's values, which no profile set: a profile that sets none leaves them.
        const yours = { RIGOUR_GITHUB_ACCOUNT: 'dev-me', RIGOUR_REVIEW_LESSONS: m.at('shared-lessons.json') };
        expect(seen(globex, yours)).toEqual({ github: 'dev-me', lessons: m.at('shared-lessons.json'), home: homes.globex });
        expect(seen(acme, yours).github).toBe('dev-acme');
    });
});

describe('a RIGOUR_HOME you set yourself', () => {
    it("turns profiles off for that run: its state goes to that home, and no profile's team applies", () => {
        const own = m.at('sandbox-home');
        expect(m.rigour(acme, ['profile', 'which'], { env: { RIGOUR_HOME: own } })).toContain(`home: ${path.join(own, '.rigour')}`);
        expect(team(acme, { RIGOUR_HOME: own })).toBeNull();
        expect(fetched('acme')).toEqual([]);
    });
});

describe('a profile without a home of its own', () => {
    it('shares the default home, so isolating its memory and lessons needs --home; it has no team mode, and says why', () => {
        // A profile written before teams needed a home (profile add refuses one now).
        m.profiles([
            { name: 'acme', match: ['github.com/acme/*'], team: { organization: 'acme', team: 'web', actor: 'dev-a', databaseUrlCommand: urlCommand('acme') } },
            { name: 'globex', match: ['github.com/globex/*'] },
        ]);
        for (const repo of [acme, globex, plain]) expect(m.rigour(repo, ['profile', 'which'])).toContain(`home: ${path.join(m.home, '.rigour')}`);
        expect(team(acme)).toBeNull();
        expect(team(globex)).toBeNull();
        expect(m.rigour(acme, ['team', 'sync'])).toContain('has no home of its own, so it has no team mode');
        expect(fetched('acme')).toEqual([]); // its credentials were never fetched
    });

    it("never takes the team the default home has configured", () => {
        fs.mkdirSync(path.join(m.home, '.rigour'));
        fs.writeFileSync(path.join(m.home, '.rigour', 'team.json'), JSON.stringify({ organizationId: 'acme', teamId: 'web', actorId: 'dev-a', databaseUrl: 'postgresql://dev@127.0.0.1:9/acme' }));
        m.profiles([
            { name: 'acme', match: [m.at('work', 'acme')] },
            { name: 'globex', match: ['github.com/globex/*'] },
        ]);
        expect(team(globex)).toBeNull();
        // And `rigour team configure` there refuses to save a team into the default home.
        const saved = m.script(globex, `
            const { saveTeamConfiguration } = await import(${JSON.stringify(coreUrl)});
            try { await saveTeamConfiguration({ organizationId: 'globex', teamId: 'core', actorId: 'dev-g', databaseUrl: 'postgresql://dev@127.0.0.1:9/globex' }); return 'saved'; } catch (e) { return e.message; }
        `);
        expect(saved).toContain('has no home of its own');
        expect(JSON.parse(fs.readFileSync(path.join(m.home, '.rigour', 'team.json'), 'utf8')).organizationId).toBe('acme');
    });
});
