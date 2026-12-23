import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConfigSchema } from '../../types/index.js';
import { removedSettings } from './removed-settings.js';

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'removed-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });
const team = (lines: string[], review = '') => fs.writeFileSync(path.join(root, 'rigour.yml'), `version: 1\nreview:\n${review}  reviewer:\n${lines.map(line => `    ${line}\n`).join('')}`);
const read = (env: NodeJS.ProcessEnv = {}, user: unknown = {}) => removedSettings(root, undefined, env, user);

describe('settings the reviewer no longer has', () => {
    it('still load, and each one turned on is said to do nothing, with what to set instead', () => {
        expect(ConfigSchema.safeParse({ version: 1, review: { reviewer: { panel: 'on', orchestrator: 'on', second_look: 'on', panel_max_items: 5, cross_models: { claude: 'haiku' } } } }).success).toBe(true);
        team(['panel: on', 'orchestrator: required', 'second_look: on', 'panel_max_items: 5']);
        expect(read()).toEqual({ notes: [
            'review.reviewer.panel: on in rigour.yml does nothing: the panel was removed: `mode: full` asks two judges, and what either finds blocks',
            'review.reviewer.orchestrator: required in rigour.yml does nothing: the orchestrator was removed: one judge reads the whole change',
            'review.reviewer.second_look: on in rigour.yml does nothing: the second look was removed',
        ] });
        expect(read({ RIGOUR_REVIEWER_PANEL: '1', RIGOUR_REVIEWER_ORCHESTRATOR: 'on' }, { orchestrator: true, reviewer: { panel: true } }).notes).toHaveLength(7);
    });

    it('say so for judges added on risk only, the cheap model and the second run, wherever they are set', () => {
        const escalate = 'does nothing: adding judges only on a risky change was removed: every review asks the judges its `mode` names, and `mode: single` asks one';
        team(['escalate: risk', 'tiers: { cheap: { claude: claude-haiku-4-5 } }'], '  coverage: true\n');
        expect(ConfigSchema.safeParse({ version: 1, review: { coverage: true, reviewer: { escalate: 'risk', tiers: { cheap: { claude: 'x' } } } } }).success).toBe(true);
        expect(read({}, { reviewer: { escalate: 'risk' } })).toEqual({ notes: [
            `review.reviewer.escalate: risk in rigour.yml ${escalate}`,
            "review.reviewer.tiers.cheap in rigour.yml does nothing: the cheap model for a low-risk change was removed: every review runs on the team's model (review.reviewer.models)",
            'review.coverage: true in rigour.yml does nothing: accounting for each changed unit, with a second run for those left out, was removed',
            `reviewer.escalate: risk in your own settings ${escalate}`,
        ] });
        team(['escalate: always', 'tiers: { cheap: {} }'], '  coverage: false\n');
        expect(read({}, { reviewer: { escalate: 'always' } })).toEqual({ notes: [] });
    });

    it('are not mentioned when off, as rigour init wrote them, or when there is no rigour.yml', () => {
        expect(read()).toEqual({ notes: [] });
        team(["panel: 'off'", 'orchestrator: off', "second_look: 'off'", 'panel_max_items: 20', 'cross_models: {}']);
        expect(read({ RIGOUR_REVIEWER_PANEL: 'off' }, { orchestrator: false, reviewer: { panel: false } })).toEqual({ notes: [] });
    });

    it('give no verdict where the team required the panel, until it requires two judges with the settings that remain', () => {
        team(['panel: required', 'mode: full']);
        expect(read().required).toContain('set `mode: full` and `mode_required: true` in its place');
        team(['panel: required', 'mode: full', 'mode_required: true']);
        expect(read().required).toBeUndefined();
    });
});
