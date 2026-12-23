import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TeamRulesCard, type TeamRulesData } from './TeamRulesParts';

type TeamRule = TeamRulesData['rules'][number];
const rule = (over: Partial<TeamRule>): TeamRule => ({ id: 'aaaaaaaaaa', source: 'AGENTS.md', line: 3, text: 'Never use console.log.', mode: 'stop', chosen: false, checked: 'words', ...over });
const html = (data: Partial<TeamRulesData>, canWrite = true) => renderToStaticMarkup(
    <TeamRulesCard data={{ rules: [], accepted: [], teamFile: true, ...data }} canWrite={canWrite} saving={false} problem={null} diff={null} onSet={() => undefined} />,
);

describe('the rules a team wrote, in Studio', () => {
    it('says for each rule what a break does and how it is checked, never more than that', () => {
        const out = html({ rules: [rule({}), rule({ id: 'b', line: 4, text: 'Every job must take the lock.', checked: 'agent' }), rule({ id: 'c', line: 5, text: 'Every feature must have tests.', checked: 'nothing' })] });
        expect(out).toContain('AGENTS.md:3 · Checked by its words, on every edit');
        expect(out).toContain('AGENTS.md:4 · The agent is asked when it finishes; its answer is shown as its own');
        expect(out).toContain('AGENTS.md:5 · Not checked unless the AI reviewer is on');
        expect(out).toContain('3 rules · 3 stop the work');
        expect(out.match(/role="radiogroup"/g)).toHaveLength(3);
        expect(out).not.toContain('set by a person');
    });

    it('offers the way back to its wording only on a rule a person set', () => {
        expect(html({ rules: [rule({ mode: 'warn', chosen: true })] })).toContain('back to its wording');
    });

    it('can be read but not changed without the key from the terminal', () => {
        const out = html({ rules: [rule({})] }, false);
        expect(out).toContain('Open Studio from the link the terminal printed');
        expect(out.match(/role="radio"[^>]*disabled=""/g)).toHaveLength(3);
    });

    it('lists what a person accepted, with who and why, and says so when there are no rules', () => {
        const out = html({ rules: [rule({})], accepted: [{ key: 'k', text: 'Never use console.log.', source: 'AGENTS.md', file: 'src/cli.ts', code: 'console.log(help);', reason: 'the CLI prints here', by: 'ana@team.dev', at: '2026-12-01T00:00:00Z' }] });
        expect(out).toContain('Breaks a person accepted');
        expect(out).toContain('the CLI prints here');
        expect(out).toContain('ana@team.dev');
        expect(html({})).toContain('None found.');
    });
});
