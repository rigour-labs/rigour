import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { githubWorkflowChecks } from './github-workflow-checks.js';
import { githubWorkflows } from './github-workflows.js';

let cwd: string;
beforeEach(() => {
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-checks-'));
    fs.mkdirSync(path.join(cwd, '.github/workflows'), { recursive: true });
});
afterEach(() => fs.rmSync(cwd, { recursive: true, force: true }));

const write = (name: string, text: string) => fs.writeFileSync(path.join(cwd, '.github/workflows', name), text);
const states = () => githubWorkflowChecks(cwd).map(c => [c.id, c.state]);

describe('githubWorkflowChecks', () => {
    it('recognises a hand-written review that runs the CLI with npx, pinned or not', () => {
        for (const run of ['npx @rigour-labs/cli review --base origin/main', 'npx --yes @rigour-labs/cli@7.0.0 review --json']) {
            write('ci.yml', `on: pull_request\njobs:\n  r:\n    steps:\n      - run: ${run}\n`);
            expect(states()[0]).toEqual(['pr', 'set up']);
        }
    });

    it('does not take a workflow that only installs the CLI, or runs another command, for the review', () => {
        write('other.yml', 'on: push\njobs:\n  r:\n    steps:\n      - run: npm install -g @rigour-labs/cli\n      - run: npx @rigour-labs/cli review-export\n');
        expect(states()[0]).toEqual(['pr', 'missing']);
    });

    it('does not take the workflow a comment starts, which names the review, for the review itself', () => {
        const request = githubWorkflows({ version: '7.1.0', defaultBranch: 'main', onRequest: true }).find(w => w.kind === 'request')!;
        write('rigour-request.yml', request.content);
        expect(states()).toEqual([['pr', 'missing'], ['pr-learn', 'optional'], ['pr-outcomes', 'optional']]);
    });

    it('calls learning and the nightly sweep optional when absent, never a failure', () => {
        const checks = githubWorkflowChecks(cwd);
        expect(checks.map(c => [c.id, c.state])).toEqual([['pr', 'missing'], ['pr-learn', 'optional'], ['pr-outcomes', 'optional']]);
        expect(checks[1].detail).toMatch(/^Not set up \(optional\)/);
    });

    it('recognises a hand-written learn workflow on a merge or on a push', () => {
        write('learn.yml', 'on:\n  push:\n    branches: [main]\njobs:\n  l:\n    steps:\n      - run: rigour learn-reviews --pr 1\n');
        expect(states()[1]).toEqual(['pr-learn', 'set up']);
        write('learn.yml', 'on:\n  pull_request:\n    types: [closed]\njobs:\n  l:\n    steps:\n      - run: rigour learn-reviews --pr 1\n');
        expect(states()[1]).toEqual(['pr-learn', 'set up']);
    });
});
