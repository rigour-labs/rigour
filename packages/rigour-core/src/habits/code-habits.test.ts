import fs from 'fs';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { codeHabits } from './code-habits.js';
import { many, removeTeamRepos, teamRepo } from './fixtures/team-repo.js';
import type { Habit } from './types.js';

afterEach(removeTeamRepos);

const about = (habits: Habit[], name: string) => habits.filter(h => h.about === name);
const kebab = (word: string) => word.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase();
const component = (word: string) => `import type { User } from '../types';\n\ntype CardProps = { user: User };\n\nexport function ${word}Card({ user }: CardProps) {\n    return <b>{user.name}</b>;\n}\n`;
/** Twenty-four components in one style: PascalCase files, exported by name, declared as functions, props as types. */
const tidy = (folder: string, count = 24) => many(count, word => [`${folder}/${word}Card.tsx`, component(word)]);

describe('the habits a repository shows', () => {
    it('says what new code should do, for which files, on what evidence, and asks one question', () => {
        const [habit] = about(codeHabits(teamRepo(tidy('src/components'))), 'component-file-name');
        expect(habit).toMatchObject({
            key: 'code:component-file-name=PascalCase@.',
            text: 'Name new component files in PascalCase, like `BudgetinvoiceCard.tsx`.',
            scope: '**/*.{tsx,jsx}',
            source: 'code',
            question: '24 of 24 component files are named in PascalCase. Is that how your team wants it?',
            evidence: { follows: 24, of: 24, exceptions: [] },
        });
        expect(habit.source === 'code' && habit.evidence.examples).toHaveLength(3);
    });

    it('holds at nine in ten of twenty files, shows who does otherwise, and keeps its key while the counts change', () => {
        const files = { ...tidy('src/components', 27), 'src/components/odd-card.tsx': component('Odd'), 'src/components/other-card.tsx': component('Other') };
        const [habit] = about(codeHabits(teamRepo(files)), 'component-file-name');
        expect(habit.evidence).toMatchObject({ follows: 27, of: 29, exceptions: ['src/components/odd-card.tsx', 'src/components/other-card.tsx'] });
        expect(habit.key).toBe('code:component-file-name=PascalCase@.');
        expect(about(codeHabits(teamRepo(tidy('src/components', 19))), 'component-file-name')).toEqual([]);
        const worse = { ...tidy('src/components', 27), ...many(4, word => [`src/components/${kebab(word)}-card.tsx`, component(word)]) };
        expect(about(codeHabits(teamRepo(worse)), 'component-file-name')).toEqual([]);
    });

    it('a repository mixed all through gives none', () => {
        const mixed = many(60, (word, n) => n % 2
            ? [`src/f${n % 4}/${word}Card.tsx`, component(word)]
            : [`src/f${n % 4}/${kebab(word)}-card.tsx`, `import { type User } from '../types';\n\ninterface CardProps { user: User }\n\nconst ${word}Card = ({ user }: CardProps) => <b>{user.name}</b>;\nexport default ${word}Card;\n`]);
        const errors = many(40, (word, n) => [`src/api/${n % 2 ? `load${word}` : `${kebab(word)}-api`}.ts`, `export function load() {\n    throw new ${n % 2 ? 'ApiError' : 'Error'}('no');\n}\n`]);
        const tests = many(40, (word, n) => [`${n % 2 ? 'src/api' : 'tests'}/${word}.${n % 3 ? 'test' : 'spec'}.ts`, `${n % 4 < 2 ? "import { it } from 'vitest';\nit" : 'test'}('works', () => {});\n`]);
        expect(codeHabits(teamRepo({ ...mixed, ...errors, ...tests }))).toEqual([]);
    });

    it('in a monorepo, each package is told its own habit and no other', () => {
        const arrow = (word: string) => `export const ${word}Card = () => <b>${word}</b>;\n`;
        const cwd = teamRepo({
            'package.json': '{"name":"root","workspaces":["packages/*"]}',
            'packages/ui/package.json': '{"name":"@acme/ui"}',
            'packages/web/package.json': '{"name":"@acme/web"}',
            ...tidy('packages/ui/src'),
            ...many(24, word => [`packages/web/src/${kebab(word)}-card.tsx`, arrow(word)]),
        });
        const habits = codeHabits(cwd);
        expect(about(habits, 'component-file-name').map(h => [h.scope, h.key])).toEqual([
            ['packages/ui/**/*.{tsx,jsx}', 'code:component-file-name=PascalCase@packages/ui'],
            ['packages/web/**/*.{tsx,jsx}', 'code:component-file-name=kebab-case@packages/web'],
        ]);
        expect(about(habits, 'component-declaration').map(h => h.question)).toEqual([
            '24 of 24 component files in `packages/ui` declare their components as functions, not as arrow functions in a const. Is that how your team wants it?',
            '24 of 24 component files in `packages/web` declare their components as arrow functions in a const, not with `function`. Is that how your team wants it?',
        ]);
    });

    it('a folder no more alike than chance would make it is no habit of its own', () => {
        const kind = (n: number) => (n % 5 ? 'function' : 'arrow');
        const write = (folder: string, count: number, how: (n: number) => string) => many(count, (word, n) => [`${folder}/${word}Card.tsx`, how(n) === 'function' ? `export function ${word}Card() { return <b/>; }\n` : `export const ${word}Card = () => <b/>;\n`]);
        const near = teamRepo({ ...write('src/a', 20, n => (n < 2 ? 'arrow' : 'function')), ...write('src/b', 60, kind) });
        expect(about(codeHabits(near), 'component-declaration')).toEqual([]);
    });

    it('is the same list in the same order every time, and nothing outside git', () => {
        const cwd = teamRepo({ ...tidy('src/components'), ...many(24, word => [`src/lib/${kebab(word)}-query.ts`, `export const x = 1;\n`]) });
        expect(codeHabits(cwd)).toEqual(codeHabits(cwd));
        fs.writeFileSync(path.join(cwd, 'src/components/draft-card.tsx'), component('Draft'));
        expect(about(codeHabits(cwd), 'component-file-name')[0].evidence).toMatchObject({ of: 24 });
        expect(codeHabits(path.join(cwd, 'missing'))).toEqual([]);
    });

    it('reads no test, generated, vendored, example or built file as the product', () => {
        const elsewhere = ['src/generated', 'vendor/kit', 'examples/shop', 'docs/site', 'dist', 'src/__tests__'].flatMap(folder => Object.entries(many(10, word => [`${folder}/${kebab(word)}-card.tsx`, component(word)])));
        const [habit] = about(codeHabits(teamRepo({ ...tidy('src/components'), ...Object.fromEntries(elsewhere) })), 'component-file-name');
        expect(habit.evidence).toMatchObject({ follows: 24, of: 24 });
    });
});

describe('what is decided already is not asked', () => {
    const errors = (extra: Record<string, string> = {}) => teamRepo({ ...many(24, word => [`src/api/${word}.ts`, `import { ApiError } from '../errors';\n\nexport function load() {\n    throw new ApiError('no');\n}\n`]), ...extra });

    it('by a linter, in the format of each', () => {
        const names = tidy('src/components');
        const decided = (config: Record<string, string>, name = 'component-file-name') => about(codeHabits(teamRepo({ ...names, ...config })), name);
        expect(decided({})).toHaveLength(1);
        expect(decided({ 'eslint.config.js': "export default [{ rules: { 'unicorn/filename-case': ['error', { case: 'pascalCase' }] } }];\n" })).toEqual([]);
        expect(decided({ 'biome.json': '{ "linter": { "rules": { "style": { "useFilenamingConvention": { "level": "error" } } } } }' })).toEqual([]);
        expect(decided({ '.eslintrc.json': '{ "rules": { "react/function-component-definition": "error" } }' }, 'component-declaration')).toEqual([]);
        expect(decided({ 'package.json': '{ "eslintConfig": { "extends": "airbnb" } }' }, 'component-declaration')).toEqual([]);
        expect(decided({ '.eslintrc.json': '{ "rules": { "unicorn/filename-case": "off" } }' })).toHaveLength(1);
        expect(decided({ 'eslint.config.js': "// 'unicorn/filename-case': 'error'\nexport default [];\n" })).toHaveLength(1);
    });

    it('for the files its part of the config is for, and no others', () => {
        const only = (folder: string) => `{ "linter": { "enabled": true }, "overrides": [{ "includes": ["${folder}/**"], "linter": { "rules": { "style": { "useFilenamingConvention": "error" } } } }] }`;
        const habits = (folder: string) => about(codeHabits(teamRepo({ ...tidy('src/components'), 'biome.json': only(folder) })), 'component-file-name');
        expect(habits('src/legacy')).toHaveLength(1);
        expect(habits('src/components')).toEqual([]);
    });

    it('by a written rule of the team, for the folder it is about', () => {
        const thrown = (extra?: Record<string, string>) => about(codeHabits(errors(extra)), 'thrown-errors').map(h => h.text);
        expect(thrown()).toEqual(['Throw `ApiError`, not a plain `Error`.']);
        expect(thrown({ 'AGENTS.md': '# Rules\n\n- Always throw `ApiError` from the API layer, never a plain `Error`.\n' })).toEqual([]);
        expect(thrown({ 'src/api/AGENTS.md': '- Always throw `ApiError` here, never a plain `Error`, so the client gets a code.\n' })).toEqual([]);
        expect(thrown({ 'tools/AGENTS.md': '- Always throw `ToolError` in the tools, never a plain `Error`, so the caller sees it.\n' })).toHaveLength(1);
    });
});

describe('how the code is written', () => {
    it('one error class, or any of several, over a plain Error', () => {
        const several = many(24, (word, n) => [`src/${word}.ts`, `export function f() {\n    // throw new Error('old')\n    throw new ${['NotFound', 'Conflict', 'Forbidden'][n % 3]}Error('x');\n}\n`]);
        expect(about(codeHabits(teamRepo(several)), 'thrown-errors').map(h => h.question)).toEqual([
            '24 of 24 files with a `throw` throw an error class such as `ConflictError`, `ForbiddenError`, `NotFoundError`, never a plain `Error`. Is that how your team wants it?',
        ]);
    });

    it('how types are imported and components exported', () => {
        const habits = codeHabits(teamRepo(tidy('src/components')));
        expect(about(habits, 'type-imports').map(h => h.text)).toEqual(['Import types in a statement of their own: `import type { User } from …`, not `import { type User }`.']);
        expect(about(habits, 'component-export').map(h => h.text)).toEqual(['Export React components by name (`export function UserCard`), never as the default export.']);
        expect(about(habits, 'props-type').map(h => h.text)).toEqual(['Declare a component\'s props with `type`, not `interface`.']);
        const biome = codeHabits(teamRepo({ ...tidy('src/components'), 'biome.json': '{ "linter": { "rules": { "recommended": true } } }' }));
        expect(about(biome, 'type-imports')).toEqual([]);
    });

    it('what the files of one folder are called, and which come in pairs', () => {
        const cwd = teamRepo({
            ...many(24, (word, n) => [`src/${n % 3}/repositories/${word}Repository.ts`, `export class ${word}Repository {}\n`]),
            ...many(22, word => [`src/routers/${word.toLowerCase()}.handler.ts`, 'export const handler = 1;\n']),
            ...many(22, word => [`src/routers/${word.toLowerCase()}.schema.ts`, 'export const schema = 1;\n']),
        });
        const habits = codeHabits(cwd);
        expect(about(habits, 'files-in-repositories').map(h => [h.text, h.scope])).toEqual([['Name the files in `repositories/` folders `*Repository.ts`, like `CustomerinvoiceRepository.ts`.', '**/repositories/*']]);
        expect(about(habits, 'pair-.handler.ts-.schema.ts').map(h => h.text)).toEqual(['Write `*.handler.ts` and `*.schema.ts` files in pairs, of the same name and side by side.']);
    });
});

describe('how the tests are written', () => {
    it('where they live, what they are called, and with what', () => {
        const cwd = teamRepo({ 'src/a.ts': 'export const a = 1;\n', ...many(24, word => [`src/${word}.test.ts`, "import { it } from 'vitest';\n\nit('adds', () => {});\n"]) });
        expect(codeHabits(cwd).map(h => h.text)).toEqual([
            'Put a test beside the file it tests, not in a separate test folder.',
            'Name test files `*.test.ts`, not `*.spec.ts`.',
            'Write tests with `vitest`, and import `describe`, `it` and `expect` from it.',
            'Write test cases with `it(…)`, not `test(…)`.',
        ]);
    });
});

describe('other languages', () => {
    const texts = (files: Record<string, string>) => codeHabits(teamRepo(files)).map(h => h.text);

    it('Python: annotations, optional types, tests', () => {
        const modules = many(24, word => [`app/${word.toLowerCase()}.py`, 'from __future__ import annotations\n\n\ndef load(name: str | None) -> None:\n    """Optional[str] in a docstring."""\n    raise AppError("no")\n']);
        const tests = many(24, word => [`tests/test_${word.toLowerCase()}.py`, 'def test_load():\n    assert True\n']);
        expect(texts({ ...modules, ...tests })).toEqual([
            'Start each Python module with `from __future__ import annotations`.',
            'Write optional types as `str | None`, not `Optional[str]`.',
            'Raise `AppError`, not a built-in exception.',
            'Write tests as plain `test_…` functions, not in classes.',
        ]);
        expect(texts({ ...modules, 'pyproject.toml': '[tool.ruff.lint]\nselect = ["E", "FA", "UP"]\n' })).toEqual(['Raise `AppError`, not a built-in exception.']);
    });

    it('Go: test assertions and packages, never the error wrapping any agent writes', () => {
        const code = many(24, word => [`pkg/${word.toLowerCase()}/run.go`, 'package run\n\nimport "fmt"\n\nfunc Run(err error) error {\n\treturn fmt.Errorf("run: %w", err)\n}\n']);
        const tests = many(24, word => [`pkg/${word.toLowerCase()}/run_test.go`, 'package run_test\n\nimport "github.com/stretchr/testify/require"\n\nfunc TestRun(t *testing.T) {\n\trequire.NoError(t, nil)\n}\n']);
        expect(texts({ ...code, ...tests })).toEqual([
            'Check results in tests with testify (`require`, `assert`), not with `if` and `t.Errorf`.',
            'Put Go tests in the `<name>_test` package, so they use only what the package exports.',
        ]);
    });

    it('Ruby, PHP and Java, and a licence header', () => {
        const ruby = many(24, word => [`lib/${word.toLowerCase()}.rb`, '# frozen_string_literal: true\n\nclass A\nend\n']);
        expect(texts(ruby)).toEqual(['Start each Ruby file with `# frozen_string_literal: true`.']);
        expect(texts({ ...ruby, '.rubocop.yml': 'Style/FrozenStringLiteralComment:\n  Enabled: true\n' })).toEqual([]);
        expect(texts({ ...ruby, '.rubocop.yml': 'Style/FrozenStringLiteralComment:\n  Enabled: false\n' })).toHaveLength(1);
        expect(texts(many(24, word => [`src/${word}.php`, `<?php\n\ndeclare(strict_types=1);\n\nfinal class ${word}\n{\n    public function __construct(private Mailer $mailer)\n    {\n    }\n}\n`]))).toEqual([
            'Start each PHP file with `declare(strict_types=1);`.', 'Declare new classes `final`.',
            'Declare constructor dependencies as promoted properties (`public function __construct(private Mailer $mailer)`).',
        ]);
        const java = codeHabits(teamRepo(many(24, (word, n) => [`src/main/java/org/acme/samples/${word.toLowerCase()}/${word}Service.java`, `/*\n * Copyright 20${10 + n} Acme.\n * Licensed under the MIT licence.\n */\npackage org.acme.samples;\n\n@Service\nclass ${word}Service {\n    private final Clock clock;\n}\n`])));
        expect(java.map(h => [h.text, h.scope])).toEqual([
            ['Start each new file with the licence header the others have, as in `src/main/java/org/acme/samples/budgetinvoice/BudgetinvoiceService.java`.', '**/*.java'],
            ['Inject dependencies through the constructor into `private final` fields, never with `@Autowired` on a field.', '**/*.java'],
        ]);
    });
});
