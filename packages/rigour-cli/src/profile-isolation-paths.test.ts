/**
 * Paths of another profile's repository named to a command or tool (`rigour check <path>`, `rigour_check` with
 * `files`), and a checkout two profiles claim equally (a worktree whose folder one profile names and whose repository
 * another does). See profile-isolation.test.ts for the machine.
 */
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RigourProfile } from '@rigour-labs/core/profile';
import { Machine, mcpCalls } from './test/profile-machine.js';

let m: Machine;
let acme: string;
let globex: string;
const homes = { acme: '', globex: '' };
const TOKEN = 'ghp_Zq8Lm2Vx9Rt4Kp7Wn3Yb6Hc1Jd5Fg0Se8Ua2';

/** Every file under `dir` whose bytes hold `text`, relative to the machine's root. */
function holding(dir: string, text: string): string[] {
    if (!fs.existsSync(dir)) return [];
    return (fs.readdirSync(dir, { recursive: true }) as string[]).map(f => path.join(dir, f))
        .filter(f => fs.statSync(f).isFile() && fs.readFileSync(f).includes(text)).map(f => path.relative(m.root, f));
}

beforeEach(() => {
    m = new Machine();
    acme = m.repo('work/acme/api', 'https://github.com/acme/api');
    globex = m.repo('work/globex/api', 'https://github.com/globex/api');
    homes.acme = m.at('homes', 'acme');
    homes.globex = m.at('homes', 'globex');
    m.profiles([
        { name: 'acme', match: [m.at('work', 'acme')], home: homes.acme },
        { name: 'globex', match: [m.at('work', 'globex')], home: homes.globex },
    ]);
    for (const repo of [acme, globex]) fs.writeFileSync(path.join(repo, 'rigour.yml'), 'version: 1\n');
    fs.writeFileSync(path.join(globex, 'src', 'secret.ts'), `export const token = "${TOKEN}";\n`);
});
afterEach(() => m.remove());

describe("a path in another profile's repository, named to rigour check or scan", () => {
    it("is refused in one line and nothing about it is kept; the run fails only when nothing else was checked", () => {
        const foreignFile = path.join(globex, 'src', 'secret.ts');
        for (const command of ['check', 'scan']) {
            const alone = m.run(acme, [command, foreignFile]);
            expect(alone.stderr, command).toContain(`Not checked: ${foreignFile}.`);
            expect(alone.stderr, command).toContain('belongs to the Rigour profile "globex"');
            expect(alone.status, command).toBe(1);
            const mixed = m.run(acme, [command, 'src/orders.ts', foreignFile]);
            expect(mixed.stderr, command).toContain(`Not checked: ${foreignFile}.`);
            expect(mixed.stdout + mixed.stderr, command).not.toContain('secret.ts:');
        }
        expect(holding(homes.acme, 'secret.ts')).toEqual([]);
        // Rigour's own compiled code names the prefix it looks for; no part of the token itself is there or anywhere else.
        expect(holding(homes.acme, 'ghp_').filter(file => !file.includes(`${path.sep}compiled${path.sep}`))).toEqual([]);
        expect(holding(homes.acme, TOKEN.slice(4, 16))).toEqual([]);
        expect(holding(path.join(acme, '.rigour'), 'secret.ts')).toEqual([]);
    }, 120_000);

    it('is refused in --files of rigour review and rigour brief too, and through a symlink in this repository', () => {
        const foreignFile = path.join(globex, 'src', 'secret.ts');
        fs.symlinkSync(foreignFile, path.join(acme, 'src', 'link.ts'));
        for (const args of [['review', '--files', foreignFile], ['brief', 'make orders safe', '--files', foreignFile], ['check', 'src/link.ts'], ['review', '--files', 'src/link.ts']]) {
            const run = m.run(acme, args);
            expect(run.stderr, args.join(' ')).toContain('belongs to the Rigour profile "globex", but Rigour runs under "acme" here');
            expect(run.status, args.join(' ')).toBe(1);
        }
        expect(holding(homes.acme, 'secret.ts')).toEqual([]);
        expect(holding(path.join(acme, '.rigour'), 'secret.ts')).toEqual([]);
    }, 120_000);
});

describe("a path in another profile's repository, named to an MCP tool", () => {
    it('is refused as an error naming the profile mismatch, and nothing about it is kept', async () => {
        const foreignFile = path.join(globex, 'src', 'secret.ts');
        fs.symlinkSync(foreignFile, path.join(acme, 'src', 'link.ts'));
        const texts = await mcpCalls(m, acme, [
            ['rigour_check', { files: [foreignFile] }],
            ['rigour_hooks_check', { files: ['src/orders.ts', foreignFile] }],
            ['rigour_review', { files: [foreignFile] }],
            ['rigour_check', { files: ['src/link.ts'] }],
            ['rigour_index', { output: path.join(globex, '.rigour', 'patterns.json') }],
            ['rigour_checkpoint', { progressPct: 50, summary: 'half way', filesChanged: [foreignFile] }],
        ]);
        expect(texts[3]).toContain('ERROR: src/link.ts');
        expect(texts[4]).toContain('ERROR: ');
        expect(fs.existsSync(path.join(globex, '.rigour'))).toBe(false);
        for (const text of [texts[0], texts[1], texts[2], texts[5]]) {
            expect(text).toContain(`ERROR: ${foreignFile}`);
            expect(text).toContain('belongs to the Rigour profile "globex", but this server started as "acme"');
        }
        expect(holding(homes.acme, 'secret.ts')).toEqual([]);
        expect(holding(path.join(acme, '.rigour'), 'secret.ts')).toEqual([]);
    }, 60_000);
});

describe('a checkout two profiles claim equally', () => {
    // acme's repository, checked out as a worktree in the folder globex's profile names.
    const claimed = (order: 'acme first' | 'globex first') => {
        const list: RigourProfile[] = [
            { name: 'acme', match: [m.at('work', 'acme')], home: homes.acme },
            { name: 'globex', match: [m.at('work', 'globex')], home: homes.globex },
        ];
        m.profiles(order === 'acme first' ? list : [...list].reverse());
        const tree = m.at('work', 'globex', 'acme-wt');
        if (!fs.existsSync(tree)) execFileSync('git', ['-C', acme, 'worktree', 'add', '-q', '-b', 'wt', tree], { env: m.env() });
        return tree;
    };

    for (const order of ['acme first', 'globex first'] as const) {
        it(`gets neither profile, says so, and keeps nothing in either home (${order})`, () => {
            const tree = claimed(order);
            const which = m.rigour(tree, ['profile', 'which']);
            expect(which).toContain('matches the Rigour profiles');
            expect(which).toMatch(/"acme" \(its main checkout's folder: .*\)/);
            expect(which).toMatch(/"globex" \(its folder: .*\)/);
            const check = m.run(tree, ['check']);
            expect(check.status).toBe(1);
            expect(check.stderr).toContain('applies none of them');

            // An agent's edit there: checked for credentials, which still block, and recorded nowhere.
            const file = path.join(tree, 'src', 'orders.ts');
            fs.writeFileSync(file, `export const token = "${TOKEN}";\n`);
            const edit = JSON.stringify({ cwd: tree, session_id: `s-${order}`, hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: file } });
            const hook = m.run(tree, ['hooks', 'check', '--stdin', '--block'], { input: edit });
            expect(hook.status).toBe(2);
            expect(hook.stderr).toContain('only checked for credentials and protected paths');
            for (const home of [homes.acme, homes.globex, m.home]) expect(holding(home, `s-${order}`)).toEqual([]);

            // Named by RIGOUR_PROFILE, as your choice, a run there uses that profile's home; still nothing is kept about it.
            expect(m.rigour(tree, ['profile', 'which'], { env: { RIGOUR_PROFILE: 'acme' } })).toContain(`home: ${path.join(homes.acme, '.rigour')}`);
            const chosen = m.run(tree, ['hooks', 'check', '--stdin', '--block'], { input: edit.replace(`s-${order}`, `c-${order}`), env: { RIGOUR_PROFILE: 'acme' } });
            expect(chosen.status).toBe(2);
            for (const home of [homes.acme, homes.globex, m.home]) expect(holding(home, `c-${order}`)).toEqual([]);
            // A profile a Rigour process applied, inherited by this one, is not a choice: neither applies.
            const inherited = { RIGOUR_PROFILE: 'acme', RIGOUR_PROFILE_SET: 'RIGOUR_HOME', RIGOUR_HOME: homes.acme };
            expect(m.rigour(tree, ['profile', 'which'], { env: inherited })).toContain('applies none of them');
        }, 120_000);
    }
});
