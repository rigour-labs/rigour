import { describe, expect, it } from 'vitest';
import { focusBlock, SPECIALISTS } from './orchestrator.js';
import { goalStep, renderPrompt, reviewSteps, type PromptInputs } from './prompt.js';

const inputs = (extra: Partial<PromptInputs>): PromptInputs => ({
    repoRoot: '/repo', branch: 'feature', head: 'abc', base: 'main', baseSha: 'def', mode: 'full', reviewsFile: 'reviews.md', humanCount: 0, prBodyFile: 'body.md',
    diffstatFile: 'stat.txt', diffFile: 'full.diff', hintsFile: 'hints.txt', contextFile: 'team.md', deltaBlock: '', mergeBlock: '', ...extra,
});
/** Every shape of prompt a change can get: with and without data access, with and without a declared goal. */
const SHAPES = [true, false].flatMap(dataAccess => [undefined, goalStep('goal.md')].map(goalBlock => ({ dataAccess, ...(goalBlock ? { goalBlock } : {}) })));
const part = (id: string) => SPECIALISTS.find(s => s.id === id)!;
/** The steps a focus block asks for, by the words that open them. */
const askedFor = (ids: string[], shape: Partial<PromptInputs>) => {
    const line = /Do step\(s\) (.+) above, fully\./.exec(focusBlock(ids.map(part), 'part-1.diff', reviewSteps(shape)))![1];
    return [...line.matchAll(/\(([^)]+)\)|"([^"]+)"/g)].map(m => m[1] ?? m[2]);
};

describe('the steps the orchestrator points a judge at', () => {
    it.each(SHAPES)('are numbered as the prompt numbers them (data: $dataAccess)', shape => {
        const prompt = renderPrompt(inputs(shape));
        for (const step of reviewSteps(shape)) {
            const opens = step.number ? `\n${step.number}. ${step.title}` : `\n${step.title}.`;
            expect(prompt, `${step.id} opens as ${opens.trim()}`).toContain(opens);
        }
        // None past the end: the prompt has no step the list does not name.
        const numbered = [...prompt.matchAll(/^(\d+)\. [A-Z]/gm)].map(m => Number(m[1]));
        expect(numbered).toEqual(reviewSteps(shape).flatMap(step => step.number ?? []));
    });

    it.each(SHAPES)('leave no step of the review to nobody when every part runs (data: $dataAccess)', shape => {
        expect(askedFor(SPECIALISTS.map(s => s.id), shape)).toEqual(reviewSteps(shape).map(step => step.title));
    });

    it('are each part\'s own, on a change that touches data and one that does not', () => {
        const data = { dataAccess: true };
        const none = { dataAccess: false };
        expect(askedFor(['correctness'], data)).toEqual(['Review the diff', 'Merge impact', 'Journey', 'Sibling parity']);
        expect(askedFor(['correctness'], none)).toEqual(['Review the diff', 'Merge impact', 'Sibling parity']);
        expect(askedFor(['production-cost'], data)).toEqual(['Review the diff', 'Read trace', 'Complexity']);
        expect(askedFor(['cleanup'], none)).toEqual(['Review the diff', 'Redundancy']);
        expect(askedFor(['rules-and-goal'], none)).toEqual(['Claims', 'Team lessons', 'Repository rules']);
        expect(askedFor(['rules-and-goal'], { goalBlock: goalStep('goal.md') })).toEqual(['Claims', 'Team lessons', 'Repository rules', 'The declared goal']);
        expect(askedFor(['prior-points'], data)).toEqual(['Prior points']);
    });
});
