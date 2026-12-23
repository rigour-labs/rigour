import fs from 'fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ConfigSchema } from '../../types/index.js';
import { runReviewer } from '../reviewer.js';
import { installFakeJudges, makeRepo, type FakeJudges } from './__tests__/judge-fakes.js';
import { defaultExec } from './exec.js';

/** The panel's rules as this run's version has them: another value is another version's. */
const rules = vi.hoisted(() => ({ key: 'panel 1 of an earlier version' }));
vi.mock('./panel.js', async original => ({ ...await original<typeof import('./panel.js')>(), get PANEL_KEY() { return rules.key; } }));

let repo: string;
let judges: FakeJudges;
beforeEach(() => {
    judges = installFakeJudges();
    repo = makeRepo();
});
afterEach(() => {
    judges.remove();
    fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const review = (panel: 'on' | 'off') => runReviewer(repo, 'main', ConfigSchema.parse({ version: 1, review: { coverage: false, reviewer: { enabled: true, reviewers: ['claude', 'codex'], mode: 'full', panel } } }), defaultExec, () => undefined, { blind: true });

it('reviews a commit again when its panel verdict was decided by an earlier version\'s rules, and only with a panel on', async () => {
    for (const [panel, runsAfterUpgrade] of [['on', 2], ['off', 0]] as const) {
        rules.key = 'panel 1 of an earlier version';
        expect((await review(panel)).cached).toBe(false);
        expect((await review(panel)).cached).toBe(true);
        const before = judges.runs().length;
        rules.key = 'panel 2 of this one';
        expect((await review(panel)).cached, `panel ${panel}`).toBe(runsAfterUpgrade === 0);
        expect(judges.runs().length - before, `panel ${panel}`).toBe(runsAfterUpgrade);
    }
}, 30_000);
