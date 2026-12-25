import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { commandsItem, guidanceItems, historyItems } from './cold-start.js';
import { type HistoryCommit } from './repo-history.js';

let repo: string;
const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
};
const json = (value: unknown) => JSON.stringify(value, null, 2);

beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-cold-'));
    execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main']);
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

describe('how the repository builds and tests', () => {
    it("gives the package manager's commands for the scripts an agent checks its change with, and says where they came from", () => {
        expect(commandsItem(repo, [])).toBeUndefined();
        write('package.json', json({ scripts: { dev: 'vite', lint: 'eslint .', build: 'tsc', test: 'vitest run', 'test:unit': 'vitest run unit', typecheck: 'tsc --noEmit', release: 'x' } }));
        expect(commandsItem(repo, [])).toEqual({
            kind: 'commands', id: 'commands',
            text: 'Build and test with npm: `npm run build`, `npm test`, `npm run test:unit`, `npm run lint`, `npm run typecheck`.',
            cite: 'package.json scripts, no lockfile, so npm',
        });
        write('pnpm-lock.yaml', '');
        expect(commandsItem(repo, [])?.text).toContain('Build and test with pnpm: `pnpm run build`, `pnpm run test`');
        expect(commandsItem(repo, [])?.cite).toBe('package.json scripts, pnpm-lock.yaml');
        // packageManager outranks a lockfile left behind.
        write('package.json', json({ packageManager: 'yarn@4.1.0', scripts: { test: 'jest' } }));
        expect(commandsItem(repo, [])).toMatchObject({ text: 'Build and test with yarn: `yarn run test`.', cite: 'package.json scripts, packageManager in package.json' });
    });

    it("adds the scripts of the package the task's files sit in, when that is not the root", () => {
        write('package.json', json({ scripts: { build: 'pnpm -r build' } }));
        write('pnpm-lock.yaml', '');
        write('packages/core/package.json', json({ scripts: { test: 'vitest', lint: 'eslint src' } }));
        const item = commandsItem(repo, ['packages/core/src/a.ts', 'packages/core/src/b.ts'])!;
        expect(item.text).toBe('Build and test with pnpm: `pnpm run build`. In packages/core/, its own scripts: `pnpm run test`, `pnpm run lint`.');
        expect(item.cite).toBe('package.json scripts, pnpm-lock.yaml, packages/core/package.json');
        expect(commandsItem(repo, ['packages/core/src/a.ts', 'README.md'])!.text).not.toContain('packages/core'); // files in two places
    });

    it('reads Cargo, Go, a Makefile and pytest when there is no package.json', () => {
        write('Cargo.toml', '[package]\nname = "x"\n');
        write('go.mod', 'module x\n');
        write('Makefile', 'build:\n\tgo build\ntest: build\n\tgo test\nrelease:\n\ttrue\n');
        write('pyproject.toml', '[tool.pytest.ini_options]\n');
        expect(commandsItem(repo, [])).toMatchObject({
            text: 'Rust: `cargo build`, `cargo test`. Go: `go build ./...`, `go test ./...`. Make: `make build`, `make test`. Python tests: `pytest`.',
            cite: 'Cargo.toml, go.mod, Makefile, pyproject.toml',
        });
    });
});

describe("the repository's own rules, summarized for any task", () => {
    beforeEach(() => {
        write('AGENTS.md', [
            '# Rules',
            '',
            '- Every job in `src/jobs/` must take `withLock()` before its first read.',
            '- Run `pnpm run lint` to ensure that your code adheres to the code standards.',
            '- This project is a build tool written in TypeScript with many plugins.',
            '- Never commit generated files; they are rebuilt in CI from the sources on every release.',
            '- To pin a dependency you must list it in the root manifest like this:',
        ].join('\n'));
        write('CONTRIBUTING.md', [
            'Hi! Thanks for helping out with this project, we are glad you are here.',
            '',
            'To develop locally, clone the repository. The package manager used to link dependencies must be pnpm. See the [setup guide](https://example.com/setup) for more.',
            '',
            '> [!NOTE] > Please open an issue before a large change, so we can agree on the approach first.',
            '',
            'Source maps for the dev server are written next to each bundle and read back by the overlay.',
        ].join('\n'));
    });

    it('serves the sentence that asks, strongest first, cited to its file and line; never a rule that names a path, prose, a lead-in or a command already given', () => {
        const items = guidanceItems(repo, '', [], new Set(), 4, 'Build and test with pnpm: `pnpm run lint`.');
        expect(items).toEqual([
            { kind: 'rule', requirement: true, text: 'Never commit generated files; they are rebuilt in CI from the sources on every release.', cite: 'AGENTS.md:6', id: expect.stringMatching(/^rule:/) },
            { kind: 'rule', text: 'The package manager used to link dependencies must be pnpm.', cite: 'CONTRIBUTING.md:3', id: expect.stringMatching(/^rule:/) },
            { kind: 'rule', text: 'Please open an issue before a large change, so we can agree on the approach first.', cite: 'CONTRIBUTING.md:5', id: expect.stringMatching(/^rule:/) },
        ]);
        expect(items.slice(1).some(i => i.requirement)).toBe(false); // contributor guides are advice
        // Without that command in the briefing, the rule that says to run it is served.
        expect(guidanceItems(repo, '', [], new Set(), 4).map(i => i.cite)).toContain('AGENTS.md:4');
        expect(guidanceItems(repo, '', [], new Set(), 1)).toHaveLength(1);
        expect(guidanceItems(repo, '', [], new Set(), 0)).toEqual([]);
        expect(guidanceItems(repo, '', [], new Set([items[0].id]), 4, 'Build and test with pnpm: `pnpm run lint`.')[0].cite).toBe('CONTRIBUTING.md:3'); // already in the briefing
    });

    it("serves a rule that asks nothing when it shares the goal's words, and cuts a long sentence at a word", () => {
        const items = guidanceItems(repo, 'source maps for the dev server overlay', [], new Set(), 4);
        expect(items[0]).toMatchObject({ text: 'Source maps for the dev server are written next to each bundle and read back by the overlay.', cite: 'CONTRIBUTING.md:7' });
        write('CLAUDE.md', `You must ${'keep every public function documented with an example and a note on its errors, '.repeat(4)}always.\n`);
        const long = guidanceItems(repo, '', [], new Set(), 4).find(i => i.cite === 'CLAUDE.md:1')!;
        expect(long.text.length).toBeLessThanOrEqual(160);
        expect(long.text).toMatch(/^You must keep every public function documented .*\w…$/);
    });
});

describe('what git history says about the task', () => {
    const commit = (hash: string, subject: string, files: string[], day: number): HistoryCommit => ({ hash, subject, files, time: Date.UTC(2026, 10, day) / 1000 });

    it('lists the past fixes on the files and the files that change with them, each cited to the git log', () => {
        write('src/parse.test.ts', '');
        const history = [
            commit('a5', 'fix(parse): keep the last token', ['src/parse.ts', 'src/parse.test.ts'], 5),
            commit('a4', 'feat: parse lists', ['src/parse.ts', 'src/parse.test.ts'], 4),
            commit('a3', 'Revert "feat: faster parse"', ['src/parse.ts'], 3),
            commit('a2', 'feat: lexer', ['src/lex.ts'], 2),
        ];
        expect(historyItems(repo, ['src/parse.ts'], history)).toEqual([
            {
                kind: 'fix', id: 'fix:a5,a3',
                text: 'Past fixes here, read them before changing this code: `a5` fix(parse): keep the last token (2026-11-05); `a3` Revert "feat: faster parse" (2026-11-03).',
                cite: 'git log of `src/parse.ts`, last 4 commits',
            },
            {
                kind: 'co-change', id: 'co-change:src/parse.test.ts',
                text: 'Usually changes together with `src/parse.ts`: `src/parse.test.ts` (2 of 3 commits). Check whether your change needs them too.',
                cite: 'git log of `src/parse.ts`, last 4 commits',
            },
        ]);
        // A new file in a folder with fixes: the folder's fixes, said to be the folder's.
        expect(historyItems(repo, ['src/new.ts'], history)[0]).toMatchObject({ text: expect.stringMatching(/^Past fixes in `src\/`, read them/), cite: 'git log of `src/`, last 4 commits' });
        expect(historyItems(repo, [], history)).toEqual([]);
        expect(historyItems(repo, ['src/parse.ts'], [])).toEqual([]);
    });
});
