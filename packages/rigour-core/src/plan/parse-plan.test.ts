import { describe, expect, it } from 'vitest';
import { parsePlan, placeOf } from './parse-plan.js';
import { repoFiles } from './plan-paths.js';
import { repoWith } from './test-helpers.test-support.js';

const FILES = [
    'package.json', 'README.md', 'src/index.ts', 'src/sync/job.ts', 'src/sync/job.test.ts', 'src/sync/label.ts', 'src/util/dates.ts',
    'src/api/routes.ts', 'src/scheduler/queue.ts', 'docs/SYNC.md', 'locales/en.json', 'packages/ui/src/index.ts', 'packages/ui/src/Badge.tsx',
];
const repo = { ...repoFiles(repoWith(Object.fromEntries(FILES.map(file => [file, '']))).dir), top: '/work/app' };
const parse = (text: string) => parsePlan(text, repo);

describe('a plan from plan mode', () => {
    const plan = parse(`# Plan: Retry a failed sync

## Context
The sync in \`src/api/routes.ts\` gives up on the first error.

## Changes
### 1. Retry three times
Edit \`/work/app/src/sync/job.ts:42\`, following the pattern in \`src/scheduler/queue.ts\`.
Proof: a job that fails twice succeeds on the third try

### 2. Show the state
- \`src/sync/label.ts\`: add "Retrying"
- update docs/SYNC.md

## Verification
- \`pnpm test\`, and label.ts shows Retrying

## Out of scope
- The scheduler (\`src/scheduler/\`)
- Parallel syncs
`);

    it('has its goal, its steps with their files and proof, and what is not included', () => {
        expect(plan.goal).toBe('Retry a failed sync');
        expect(plan.steps).toEqual([
            { id: 1, text: 'Retry three times', files: ['src/sync/job.ts'], proof: 'a job that fails twice succeeds on the third try' },
            { id: 2, text: 'Show the state', files: ['src/sync/label.ts', 'docs/SYNC.md'], proof: '`pnpm test`, and label.ts shows Retrying' },
        ]);
        expect(plan.notIncluded).toEqual([{ text: 'The scheduler (`src/scheduler/`)', paths: ['src/scheduler'] }, { text: 'Parallel syncs', paths: [] }]);
    });

    it('does not count a file it only tells the story of, or only reads', () => {
        expect(plan.files).toEqual(['src/sync/job.ts', 'src/sync/label.ts', 'docs/SYNC.md']);
        expect(placeOf(plan, 'src/api/routes.ts')).toEqual({});
        expect(placeOf(plan, 'src/scheduler/queue.ts')).toEqual({ excluded: 'The scheduler (`src/scheduler/`)' });
    });
});

describe('plans written other ways', () => {
    it('reads a checklist with nested files and tests', () => {
        const plan = parse('Fix the label\n\n- [ ] Correct the wording\n  - Files: src/sync/label.ts\n  - Tests: src/sync/label.test.ts "says Paused"\n- [ ] Mention it in the README.md\n\nNot included: src/api/');
        expect(plan.steps).toEqual([
            { id: 1, text: 'Correct the wording', files: ['src/sync/label.ts', 'src/sync/label.test.ts'], proof: 'src/sync/label.test.ts "says Paused"' },
            { id: 2, text: 'Mention it in the README.md', files: ['README.md'] },
        ]);
        expect(plan.goal).toBe('Fix the label');
        expect(placeOf(plan, 'src/api/routes.ts')).toEqual({ excluded: 'src/api/' });
    });

    it('reads a files section, a table, short names and globs', () => {
        const plan = parse('## Goal\nBadges.\n## Files to change\n| File | Why |\n|---|---|\n| `ui/src/Badge.tsx` | colour |\n| `job.ts` | state |\n- `locales/*.json`\n- `src/sync/limits.ts` (new)\n');
        expect(plan.files).toEqual(['packages/ui/src/Badge.tsx', 'src/sync/job.ts', 'locales/*.json', 'src/sync/limits.ts']);
        expect(plan.goal).toBe('Badges.');
    });

    it('takes headings as steps when it names no steps, and Windows paths and line endings', () => {
        const plan = parsePlan('# Tidy\r\n\r\n## Rename the job\r\nIn `C:\\work\\app\\src\\sync\\job.ts`\r\n\r\n## Export it\r\n`src\\index.ts`\r\n', { ...repo, top: 'C:\\work\\app' });
        expect(plan.steps.map(s => [s.text, s.files])).toEqual([['Rename the job', ['src/sync/job.ts']], ['Export it', ['src/index.ts']]]);
    });

    it('a step that bumps a dependency may write the manifest', () => {
        expect(parse('1. Bump the zod dependency to v4').files).toEqual(['package.json']);
    });

    it('reads files without a known extension, and a plan without steps as one step', () => {
        const plan = parse('Document the port in README.md and .env.example, for .ts files too, and set it in the Dockerfile.');
        expect(plan.files).toEqual(['README.md', '.env.example', 'Dockerfile']);
        expect(parse('Turn on strict in tsconfig.json (Vue.js stays).').files).toEqual(['**/tsconfig.json']);
        expect(plan.steps).toMatchObject([{ id: 1, files: plan.files }]);
    });

    it('does not take a branch, a media type, a version, a URL, a method or "and/or" for a file', () => {
        const plan = parse('- Use `application/json` and/or text on `origin/main`, Node.js 22.13, `res.json`, https://example.com/a/b.ts, `/api/sync`, read/write, `@scope/pkg`');
        expect(plan.files).toEqual([]);
        expect(plan.steps).toHaveLength(1);
    });

    it('keeps out of what it says to leave alone, and a file both planned and mentioned there stays planned', () => {
        const plan = parse('## Steps\n1. Change `src/sync/job.ts` without touching `src/sync/label.ts`\n2. Leave `src/util/dates.ts` as is\n## Out of scope\n- Making `src/sync/job.ts` parallel');
        expect(plan.files).toEqual(['src/sync/job.ts']);
        expect(placeOf(plan, 'src/sync/label.ts').excluded).toBeTruthy();
        expect(placeOf(plan, 'src/util/dates.ts').excluded).toBeTruthy();
        expect(placeOf(plan, 'src/sync/job.ts')).toEqual({ planned: 'src/sync/job.ts' });
    });

    it('the narrowest word counts: a file planned inside a folder left out, and the other way round', () => {
        const plan = { files: ['src/api/routes.ts', 'src/sync'], notIncluded: [{ text: 'the API', paths: ['src/api'] }, { text: 'the label', paths: ['src/sync/label.ts'] }] };
        expect(placeOf(plan, 'src/api/routes.ts').planned).toBe('src/api/routes.ts');
        expect(placeOf(plan, 'src/api/other.ts').excluded).toBe('the API');
        expect(placeOf(plan, 'src/sync/label.ts').excluded).toBe('the label');
    });

    it('knows a plan that adds to the one in force', () => {
        expect(parse('This adds to the approved plan: fix `src/index.ts`').adds).toBe(true);
        expect(parse('Add paging to `src/index.ts`').adds).toBe(false);
    });

    it('skips examples in a code block, but reads a list of paths in one', () => {
        expect(parse("## Steps\n1. Do it\n```ts\nimport x from './src/util/dates.ts';\n```\n```\nsrc/sync/job.ts\nsrc/sync/label.ts # wording\n```").files).toEqual(['src/sync/job.ts', 'src/sync/label.ts']);
    });
});
