/**
 * `rigour review --diff-tests`: behaviour changes found by running changed
 * functions before and after the change, as review findings on the changed line.
 */
import { execFileSync } from 'child_process';
import { runDiffTests, type BehaviourChange } from '../deep/diff-tests/run.js';
import { createProvider } from '../inference/index.js';
import type { DeepOptions, Failure } from '../types/index.js';
import type { DiffSource } from './git-diff.js';
import { codeRunRefusal } from './reviewer/run-code.js';

/** --diff-tests runs the change's own test runner (its node_modules/.bin/vitest or jest): refused where run_code is. */
export function diffTestsRefusal(context: { ci: boolean; independent: boolean }): string | undefined {
    const why = codeRunRefusal({ ...context, backtest: false });
    return why && `--diff-tests refused: ${why}; the change's tests were not run`;
}

export async function diffTestFailures(cwd: string, source: DiffSource | undefined, deep: DeepOptions): Promise<Failure[]> {
    const provider = createProvider(deep);
    await provider.setup();
    try {
        const changes = await runDiffTests({
            cwd, baseRef: baseRef(cwd, source), focusLines: deep.focusLines ?? {}, prBody: deep.prBody,
            provider, inference: { maxTokens: 1024, temperature: 0.2 },
        });
        return changes.map(toFailure);
    } finally {
        provider.dispose();
    }
}

/** What the change is compared with: the merge base for a branch review, HEAD for working changes. */
function baseRef(cwd: string, source: DiffSource | undefined): string {
    if (source?.mode !== 'base') return 'HEAD';
    return execFileSync('git', ['merge-base', source.base, 'HEAD'], { cwd, encoding: 'utf8' }).trim();
}

function toFailure(change: BehaviourChange): Failure {
    return {
        id: 'diff-tests',
        title: `[diff-tests] ${change.name} behaves differently after this change`,
        details: `\`${change.call}\` ${change.before} before this change and ${change.after} after it.`,
        severity: 'medium',
        provenance: 'deep-analysis',
        files: [change.file],
        line: change.line,
        hint: 'If this is intended, say so in the PR description; otherwise restore the old behaviour for this input.',
        source: 'hybrid',
        verified: true,
    };
}

/**
 * A function that behaves differently is a proven difference, not a proven defect: an intended change differs too. It
 * blocks only when the change declares behaviour it keeps (an invariant in its goal); otherwise it is likely, shown,
 * never a block.
 */
export function withDiffTestCertainty(failures: Failure[], declaresInvariant: boolean): Failure[] {
    return failures.map(f => ({ ...f, certainty: declaresInvariant ? 'proven' : 'likely' }));
}
