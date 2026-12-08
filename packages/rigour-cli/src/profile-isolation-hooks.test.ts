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
import { Machine } from './test/profile-machine.js';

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
        expect(out).toContain('only checked for credentials');
        expect(out).toContain('belongs to the Rigour profile "globex"');
        expect(holding(homes.acme, 'globex')).toEqual([]);
        expect(holding(homes.acme, globex)).toEqual([]);
        expect(fs.existsSync(stateOf(homes.acme, globex))).toBe(false);

        // A credential written into that file is still found, and blocks the edit.
        fs.writeFileSync(file, `export const token = "ghp_${'a1B2c3D4e5'.repeat(3)}a1B2c3";\n`);
        const blocked = m.run(acme, ['hooks', 'check', '--stdin', '--block'], { input: edit(acme, file, 'session-e2') }).status;
        expect(blocked).toBe(2);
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

describe("a git worktree of a profile's repository, made outside the folder the profile names", () => {
    it("applies that repository's profile", () => {
        const tree = m.at('elsewhere', 'acme-api-wt');
        execFileSync('git', ['-C', acme, 'worktree', 'add', '-q', '-b', 'wt', tree], { env: m.env() });
        expect(m.rigour(tree, ['profile', 'which'])).toContain(`home: ${path.join(homes.acme, '.rigour')}`);
        expect(m.rigour(path.join(tree, 'src'), ['profile', 'which'])).toContain(`home: ${path.join(homes.acme, '.rigour')}`);
    });
});
