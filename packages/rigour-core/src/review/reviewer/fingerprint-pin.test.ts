import { createHash } from 'crypto';
import fs from 'fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConfigSchema } from '../../types/index.js';
import { runReviewer } from '../reviewer.js';
import { defaultExec } from './exec.js';
import { installFakeJudges, makeRepo, portable, write, type FakeJudges } from './__tests__/judge-fakes.js';
import { VerdictStore } from './store.js';
import { CI_MARKERS } from '../../telemetry/telemetry.js';

/**
 * A changed verdict key re-runs every cached review, paid, for every user. With review.reviewer.instructions and
 * run_code unset, the keys and the prompt must be exactly what 7.0.14 produced: these values were taken from it.
 * The orchestrator's inputs key and prompt were taken again when its focus block began to name the steps it means: the
 * prompt 7.0.14 gave asked for the wrong ones, so a verdict from it is not reused.
 */
const PINNED = {
    single: { inputsKey: '43861ab5c61b6153', rulesHash: '58cd707dc0022766', prompt: 'bc384b6a1d4df710' },
    orchestrator: { inputsKey: '8d558455db1f2d5f', rulesHash: '58cd707dc0022766', prompt: '80660930a161e62e' },
};

let repo: string;
let judges: FakeJudges;
const saved: Record<string, string | undefined> = {};
beforeEach(() => {
    judges = installFakeJudges();
    repo = makeRepo({ 'AGENTS.md': '# Rules\n- Bound every read.\n' });
    // CI services' variables refuse run_code (run-code.ts): cleared, so the keys are the same wherever the suite runs.
    for (const name of CI_MARKERS) {
        saved[name] = process.env[name];
        delete process.env[name];
    }
});
afterEach(() => {
    judges.remove();
    fs.rmSync(repo, { recursive: true, force: true });
    for (const [name, value] of Object.entries(saved)) if (value !== undefined) process.env[name] = value;
});

const config = (extra: Record<string, unknown> = {}) => ConfigSchema.parse({ version: 1, review: { coverage: false, reviewer: { enabled: true, reviewers: ['claude'], ...extra } } });
const hash = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);

async function keysOf(extra: Record<string, unknown>, orchestrator: boolean): Promise<{ inputsKey?: string; rulesHash?: string; prompt: string }> {
    const result = await runReviewer(repo, 'main', config(extra), defaultExec, () => undefined, { blind: true, force: true, orchestrator });
    expect(result.outcome).toBe('passed');
    const state = (await VerdictStore.open(repo, defaultExec))!.branchState('feature')!;
    return { inputsKey: state.inputsKey, rulesHash: state.rulesHash, prompt: hash(portable(judges.runs().at(-1)!.prompt, repo)) };
}

describe('the verdict fingerprint with the judge switches unset', () => {
    it('keeps the verdict keys byte-identical to the pinned ones for one judge and for the orchestrator, on every platform', async () => {
        const keys = ({ inputsKey, rulesHash }: { inputsKey?: string; rulesHash?: string }) => ({ inputsKey, rulesHash });
        expect(keys(await keysOf({}, false))).toEqual(keys(PINNED.single));
        expect(keys(await keysOf({}, true))).toEqual(keys(PINNED.orchestrator));
    });

    it.runIf(process.platform !== 'win32')('keeps the prompt byte-identical to the pinned one too (POSIX only: the prompt names this machine\'s paths, pinned with POSIX ones)', async () => {
        expect((await keysOf({}, false)).prompt).toBe(PINNED.single.prompt);
        expect((await keysOf({}, true)).prompt).toBe(PINNED.orchestrator.prompt);
    });

    it('changes, keys and prompt, once the team names its review instructions or turns run_code on', async () => {
        write(repo, { 'docs/review-rubric.md': 'Check every migration runs before the code that needs it.\n' });
        const withInstructions = await keysOf({ instructions: 'docs/review-rubric.md' }, false);
        expect(withInstructions.inputsKey).not.toBe(PINNED.single.inputsKey);
        expect(withInstructions.rulesHash).not.toBe(PINNED.single.rulesHash);
        expect(withInstructions.prompt).not.toBe(PINNED.single.prompt);
        // run_code is read from the base (run-code-base.ts): the team turns it on on main.
        fs.rmSync(repo, { recursive: true, force: true });
        repo = makeRepo({ 'AGENTS.md': '# Rules\n- Bound every read.\n', 'rigour.yml': 'version: 1\nreview:\n  reviewer:\n    run_code: "on"\n' });
        const withoutRunCode = await keysOf({}, false);
        const withRunCode = await keysOf({ run_code: 'on' }, false);
        expect(withRunCode.inputsKey).not.toBe(withoutRunCode.inputsKey);
        expect(withRunCode.inputsKey).not.toBe(PINNED.single.inputsKey);
        expect(withRunCode.inputsKey).not.toBe(withInstructions.inputsKey);
    }, 20_000); // three reviews on two real repositories: about 4s alone, longer while every package's suite runs at once
});
