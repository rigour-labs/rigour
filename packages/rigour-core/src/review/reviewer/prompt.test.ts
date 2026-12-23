import { expect, it } from 'vitest';
import { goalStep, renderPrompt, type PromptInputs } from './prompt.js';

const inputs: PromptInputs = { repoRoot: '/repo', branch: 'b', head: 'h', base: 'main', baseSha: 's', mode: 'full', reviewsFile: '/in/reviews.md', humanCount: 1, prBodyFile: '/in/body.md', diffstatFile: '/in/stat', diffFile: '/in/full.diff', hintsFile: '/in/hints', contextFile: '/in/context.md', deltaBlock: '- DELTA\n', mergeBlock: '- MERGE\n', goalBlock: goalStep('/in/goal.md'), reviewPoints: true, maxReviewPoints: 5 };

it('gives the short prompt every input and every list a verdict is read from, without the steps or their working lists', () => {
    const [steps, short] = [renderPrompt(inputs), renderPrompt({ ...inputs, short: true })];
    for (const text of ['/in/reviews.md', '/in/body.md', '/in/stat', '/in/full.diff', '/in/hints', '/in/context.md', '/in/goal.md', '- DELTA', '- MERGE', 'Report at most five,', '"prior_points":[', '"lessons":[', '"rules":[', '"goal":[', '"findings":[', '"carried":[', '"resolved_previous":[']) {
        expect(steps).toContain(text);
        expect(short).toContain(text);
    }
    for (const text of ['1. Prior points.', 'Sibling parity.', '"reads":[', '"journey":[']) {
        expect(steps).toContain(text);
        expect(short).not.toContain(text);
    }
    expect(short.length).toBeLessThan(steps.length / 2);
});
