/**
 * Whether Codex runs Rigour's hooks. It skips a hook the person has not trusted without a word, and its record of what
 * is trusted is its own; what can be told is whether one of them ever ran here, from what Rigour wrote when it did.
 */
import { eventsOfKind } from '@rigour-labs/core';
import { CODEX_TRUST } from './hooks-for-codex.js';
import type { SetupCheck } from './repo-setup.js';

/** What each hook that ran leaves in the repository's threads. */
const LEFT_BY = { brief: 'the briefing', 'edit-check': 'the check after an edit', 'stop-review': 'the stop review' } as const;

/** `config`: the hook files Codex reads here, as text; undefined when none of them runs Rigour. */
export function codexTrustCheck(cwd: string, config: string, ago: (at: string) => string): SetupCheck | undefined {
    if (!/\bhooks run\b/.test(config)) return undefined;
    const name = 'Codex runs Rigour\'s hooks';
    const seen = (Object.keys(LEFT_BY) as Array<keyof typeof LEFT_BY>).map(kind => ({ what: LEFT_BY[kind], at: eventsOfKind(cwd, kind).filter(event => event.agent === 'codex').at(-1)?.at }));
    const ran = seen.filter((hook): hook is { what: typeof hook.what; at: string } => !!hook.at);
    if (!ran.length) return { id: 'codex', name, state: 'set up', detail: 'Installed; none has ever run here', fix: `${CODEX_TRUST}. Trust them again after a setup that changed them` };
    return { id: 'codex', name, state: 'working', detail: ran.map(hook => `${hook.what} last ran ${ago(hook.at)}`).join(', ') };
}
