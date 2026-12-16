import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { issueArbitrationToken, signArbitrationDecision } from '@rigour-labs/core';
import { pollArbitration } from './arbitration-poll.js';
import { handleRun, handleRunSupervised } from './execution-handlers.js';

let cwd: string;
let home: string;
const previousHome = process.env.RIGOUR_HOME;
beforeEach(() => {
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'arbitration-'));
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'arbitration-home-'));
    process.env.RIGOUR_HOME = home; // tokens live outside the workspace: never the real home in tests
    fs.mkdirSync(path.join(cwd, '.rigour'));
});
afterEach(() => {
    if (previousHome === undefined) delete process.env.RIGOUR_HOME; else process.env.RIGOUR_HOME = previousHome;
    fs.rmSync(cwd, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
});

const log = (event: object) => fs.appendFileSync(path.join(cwd, '.rigour/events.jsonl'), JSON.stringify(event) + '\n');

describe('pollArbitration', () => {
    it('ignores an approval any process appended to the event log', async () => {
        const token = await issueArbitrationToken(cwd, 'r1');
        log({ tool: 'human_arbitration', requestId: 'r1', decision: 'approve' });
        expect(await pollArbitration(cwd, 'r1', token, 1)).toBe('timeout-deny');
    });

    it('accepts the decision Studio signed for this request', async () => {
        const token = await issueArbitrationToken(cwd, 'r2');
        log({ tool: 'human_arbitration', requestId: 'r2', decision: 'approve', proof: await signArbitrationDecision(cwd, 'r2', 'approve') });
        expect(await pollArbitration(cwd, 'r2', token, 1)).toBe('approve');
    });
});

describe('supervised command approval', () => {
    async function approve(requestId: string) {
        const events = path.join(cwd, '.rigour/events.jsonl');
        await vi.waitFor(() => {
            const lines = fs.readFileSync(events, 'utf8').trim().split('\n');
            expect(lines.map(line => JSON.parse(line))).toContainEqual(expect.objectContaining({
                type: 'interception_requested', requestId,
            }));
        });
        const proof = await signArbitrationDecision(cwd, requestId, 'approve');
        expect(proof).toEqual(expect.any(String));
        log({ tool: 'human_arbitration', requestId, decision: 'approve', proof });
    }

    it('requests approval at the checkout root and executes from the requested package', async () => {
        execFileSync('git', ['init', '--quiet'], { cwd });
        const packageDir = path.join(cwd, 'package');
        fs.mkdirSync(packageDir);
        const abort = new AbortController();
        const run = handleRun(packageDir, 'git rev-parse --show-prefix', 'nested', abort.signal);
        try {
            await approve('nested');
            const result = await run;
            expect(result.isError).toBeUndefined();
            expect(result.content[0].text).toContain('STDOUT:\npackage/');
        } finally {
            abort.abort();
            await run.catch(() => {});
        }
    });

    it('reports an approved command failure without running gates or retrying it', async () => {
        const runGates = vi.fn();
        const run = handleRunSupervised({
            runner: { run: runGates } as unknown as Parameters<typeof handleRunSupervised>[0]['runner'],
            cwd, command: 'git rev-parse --show-toplevel', maxRetries: 3, dryRun: false, requestId: 'failure',
            signal: AbortSignal.timeout(3_000),
        });
        await approve('failure');
        const result = await run;
        expect(result.isError).toBe(true);
        expect(result.content[0].text).toContain('Command failed on iteration 1');
        expect(result.content[0].text).toContain('not a git repository');
        expect(runGates).not.toHaveBeenCalled();
    });

    it('stops waiting if the MCP client cancels the request', async () => {
        const token = await issueArbitrationToken(cwd, 'cancelled');
        const abort = new AbortController();
        const decision = pollArbitration(cwd, 'cancelled', token, 60_000, abort.signal);
        abort.abort();
        await expect(decision).rejects.toMatchObject({ name: 'AbortError' });
    });
});
