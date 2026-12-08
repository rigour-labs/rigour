/**
 * The edit check and the push gate when an agent's session reaches a repository of another profile: an edit of a file in
 * it, a session whose directory is it, a push to it, and a git worktree of a profile's repository made outside the
 * folder the profile names. See profile-isolation.test.ts for the machine.
 */
import { execFileSync } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Machine, studioUrl } from './test/profile-machine.js';

let m: Machine;
let acme: string;
let globex: string;
const homes = { acme: '', globex: '' };

/** Every file under `dir` whose bytes hold `text`, relative to the machine's root. */
function holding(dir: string, text: string): string[] {
    if (!fs.existsSync(dir)) return [];
    return (fs.readdirSync(dir, { recursive: true }) as string[]).map(f => path.join(dir, f))
        .filter(f => fs.statSync(f).isFile() && fs.readFileSync(f).includes(text)).map(f => path.relative(m.root, f));
}

/** Where a home keeps what Rigour records about one repository (core user-state.ts repoStateDir). */
const stateOf = (home: string, repo: string) => path.join(home, '.rigour', 'repos', crypto.createHash('sha256').update(fs.realpathSync.native(repo)).digest('hex').slice(0, 16));

/** Claude Code's payload for an edit of `file`, from a session in `cwd`. */
const edit = (cwd: string, file: string, session: string) => JSON.stringify({ cwd, session_id: session, hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: file } });

beforeEach(() => {
    m = new Machine();
    acme = m.repo('work/acme/api', 'https://github.com/acme/api');
    globex = m.repo('work/globex/api', 'https://github.com/globex/api');
    homes.acme = m.at('homes', 'acme');
    homes.globex = m.at('homes', 'globex');
    m.profiles([
        { name: 'acme', match: [m.at('work', 'acme')], home: homes.acme },
        { name: 'globex', match: ['github.com/globex/*'], home: homes.globex },
    ]);
});
afterEach(() => m.remove());

describe('the edit check, for a file in a repository of another profile', () => {
    it("records nothing about it in this profile's home, says it was only checked for credentials, and still blocks a credential", () => {
        const file = path.join(globex, 'src', 'orders.ts');
        fs.writeFileSync(file, 'export function saveOrder(id: string) {\n    return id;\n}\n');
        const out = m.rigour(acme, ['hooks', 'check', '--stdin'], { input: edit(acme, file, 'session-e1') });
        expect(out).toContain('only checked for credentials and protected paths');
        expect(out).toContain('belongs to the Rigour profile "globex"');
        expect(holding(homes.acme, 'globex')).toEqual([]);
        expect(holding(homes.acme, globex)).toEqual([]);
        expect(fs.existsSync(stateOf(homes.acme, globex))).toBe(false);

        // A credential written into that file is still found, and blocks the edit.
        fs.writeFileSync(file, `export const token = "ghp_${'a1B2c3D4e5'.repeat(3)}a1B2c3";\n`);
        const blocked = m.run(acme, ['hooks', 'check', '--stdin', '--block'], { input: edit(acme, file, 'session-e2') }).status;
        expect(blocked).toBe(2);
    }, 60_000);

    it('gives a credential the verdict it gets under its own profile, whatever surrounds it', () => {
        const file = path.join(globex, 'src', 'orders.ts');
        // A token that reads as real: context around it lowers the prompt scanner's confidence, never the edit check's verdict.
        const token = 'ghp_Zq8Lm2Vx9Rt4Kp7Wn3Yb6Hc1Jd5Fg0Se8Ua2';
        const variants = {
            envContext: `const fallback = process.env.GITHUB_TOKEN ?? "${token}";\n`,
            exampleComment: `// example config\nexport const token = "${token}";\n`,
            postgresUrl: 'export const url = "postgresql://admin:s3cr3tPassw0rd@db.internal:5432/orders";\n',
            agentMemory: 'Connect with postgresql://admin:s3cr3tPassw0rd@db.internal:5432/orders\n',
            clean: 'export function saveOrder(id: string) {\n    return id;\n}\n',
        };
        for (const [name, content] of Object.entries(variants)) {
            const target = name === 'agentMemory' ? path.join(globex, 'CLAUDE.md') : file; // an agent's memory file
            fs.writeFileSync(target, content);
            const edit = (cwd: string, _f: string, session: string) => JSON.stringify({ cwd, session_id: session, hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: target } });
            const own = m.run(globex, ['hooks', 'check', '--stdin', '--block'], { input: edit(globex, file, `own-${name}`) });
            const cross = m.run(acme, ['hooks', 'check', '--stdin', '--block'], { input: edit(acme, file, `cross-${name}`) });
            expect(cross.status, name).toBe(own.status);
            if (name === 'envContext' || name === 'exampleComment') expect(cross.status, name).toBe(2);
            if (name === 'clean') expect(cross.status, name).toBe(0);
            if (name === 'agentMemory') expect(cross.status, name).toBe(2);
        }
        expect(holding(homes.acme, 'globex')).toEqual([]);
    }, 120_000);

    it("checks what a shell call wrote into another profile's repository, only that, and records nothing about it", () => {
        // A personal install's machine hooks run for the agent's project, acme's checkout; the shell call runs in globex's.
        m.script(acme, `(await import(${JSON.stringify(studioUrl('personal.js'))})).enableHere(process.cwd());`);
        const token = 'ghp_Zq8Lm2Vx9Rt4Kp7Wn3Yb6Hc1Jd5Fg0Se8Ua2';
        const older = path.join(globex, 'src', 'older.ts'); // changed before the call: not the call's to answer for
        fs.writeFileSync(older, `export const token = "${token}";\n`);
        fs.utimesSync(older, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
        const env = { CLAUDE_PROJECT_DIR: acme };
        const call = (id: string, event: string) => JSON.stringify({ cwd: globex, session_id: 'session-s1', tool_use_id: id, hook_event_name: event, tool_name: 'Bash', tool_input: { command: 'node write.js' } });
        // The hook before the call records when it started; the call writes nothing.
        m.run(acme, ['hooks', 'push', '--if-enabled'], { input: call('call-s1', 'PreToolUse'), env });
        const quiet = m.run(acme, ['hooks', 'check', '--stdin', '--block', '--if-enabled'], { input: call('call-s1', 'PostToolUse'), env });
        expect(quiet.stderr).toContain('A shell call wrote 0 file(s)');
        expect(quiet.status).toBe(0);
        // The next call writes a token: that file is checked, and blocks.
        m.run(acme, ['hooks', 'push', '--if-enabled'], { input: call('call-s2', 'PreToolUse'), env });
        fs.writeFileSync(path.join(globex, 'src', 'orders.ts'), `export const token = "${token}";\n`);
        const blocked = m.run(acme, ['hooks', 'check', '--stdin', '--block', '--if-enabled'], { input: call('call-s2', 'PostToolUse'), env });
        expect(blocked.stderr).toContain('A shell call wrote 1 file(s)');
        expect(blocked.stderr).not.toContain('older.ts');
        expect(blocked.status).toBe(2);
        // With no record of when a call started, nothing is checked, and the line says so.
        const unknown = m.run(acme, ['hooks', 'check', '--stdin', '--block', '--if-enabled'], { input: call('call-s9', 'PostToolUse'), env });
        expect(unknown.stderr).toContain('when it started was not recorded');
        expect(holding(homes.acme, 'globex')).toEqual([]);
        expect(fs.existsSync(stateOf(homes.acme, globex))).toBe(false);
    }, 60_000);

    it("checks and records an edit in the session's own repository in its own profile's home, wherever the hook started", () => {
        const file = path.join(globex, 'src', 'orders.ts');
        fs.writeFileSync(file, 'export function saveOrder(id: string) {\n    return id;\n}\n');
        // The hook process starts in acme's checkout; the session's directory is globex's.
        const out = m.rigour(acme, ['hooks', 'check', '--stdin'], { input: edit(globex, file, 'globex-session-7') });
        expect(out).not.toContain('only checked for credentials');
        // The session's baseline: kept for globex's repository, in globex's home; nothing about acme's checkout there.
        expect(holding(stateOf(homes.globex, globex), 'globex-session-7')).toHaveLength(1);
        expect(fs.existsSync(stateOf(homes.globex, acme))).toBe(false);
        expect(holding(homes.acme, 'globex-session-7')).toEqual([]);
    }, 60_000);
});

describe("a push from one profile's session to another profile's repository", () => {
    it("is gated in that repository, under its own profile", () => {
        const push = JSON.stringify({ cwd: acme, session_id: 'p1', tool_use_id: 'call-77', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: `git -C ${globex} push origin main` } });
        const out = m.rigour(acme, ['hooks', 'push'], { input: push });
        expect(out).not.toContain('did not run');
        // The gate's own run in globex's repository kept its state in globex's home; acme's home has none about globex's.
        expect(fs.existsSync(stateOf(homes.globex, globex))).toBe(true);
        expect(fs.existsSync(stateOf(homes.acme, globex))).toBe(false);
    }, 120_000);
});

describe('the push gate run in the other profile\'s repository', () => {
    it('finds a push target named relative to the agent\'s shell, wherever the hook process started', () => {
        const push = JSON.stringify({ cwd: acme, session_id: 'p2', tool_use_id: 'call-78', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'cd ../../globex/api && git push origin main' } });
        m.rigour(m.root, ['hooks', 'push'], { input: push });
        expect(fs.existsSync(stateOf(homes.globex, globex))).toBe(true);
    }, 120_000);

    it('is stopped, and the push refused saying so, when it runs past its time', () => {
        const push = JSON.stringify({ cwd: acme, session_id: 'p3', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: `git -C ${globex} push origin main` } });
        const run = m.run(acme, ['hooks', 'push'], { input: push, env: { RIGOUR_PUSH_GATE_TIMEOUT_MS: '1' } });
        expect(run.status).toBe(2);
        expect(run.stderr).toContain('took longer than');
    }, 60_000);
});

describe("a git worktree of a profile's repository, made outside the folder the profile names", () => {
    it("applies that repository's profile", () => {
        const tree = m.at('elsewhere', 'acme-api-wt');
        execFileSync('git', ['-C', acme, 'worktree', 'add', '-q', '-b', 'wt', tree], { env: m.env() });
        expect(m.rigour(tree, ['profile', 'which'])).toContain(`home: ${path.join(homes.acme, '.rigour')}`);
        expect(m.rigour(path.join(tree, 'src'), ['profile', 'which'])).toContain(`home: ${path.join(homes.acme, '.rigour')}`);
    });
});
