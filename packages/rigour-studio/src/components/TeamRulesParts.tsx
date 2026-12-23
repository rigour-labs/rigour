/** The team's written rules as Studio draws them. TeamRules.tsx loads the data and saves changes. */
import React from 'react';
import { Segmented, TeamDiff } from './ReviewerParts';
import { plural } from './storyData';
import { Card, Chip, Clamp, Empty, FilterBar, Pager, matchesQuery, usePaged } from './ui';
import './governance.css';

export type RuleMode = 'stop' | 'warn' | 'off';
interface TeamRule {
    id: string;
    source: string;
    line?: number;
    text: string;
    mode: RuleMode;
    chosen: boolean;
    checked: 'words' | 'agent' | 'nothing';
}
interface AcceptedBreak { key: string; text: string; source: string; file: string; code: string; reason: string; by: string; at: string }
export interface TeamRulesData { rules: TeamRule[]; accepted: AcceptedBreak[]; teamFile: boolean }

/** How a break is found without the AI reviewer, in words that promise no more than that. */
const CHECKED: Record<TeamRule['checked'], string> = {
    words: 'Checked by its words, on every edit',
    agent: 'The agent is asked when it finishes; its answer is shown as its own',
    nothing: 'Not checked unless the AI reviewer is on',
};
const MODES: Array<{ value: RuleMode; label: string }> = [{ value: 'stop', label: 'stop' }, { value: 'warn', label: 'warn' }, { value: 'off', label: 'off' }];

const RuleRow: React.FC<{ rule: TeamRule; disabled: boolean; onSet: (mode: RuleMode | null) => void }> = ({ rule, disabled, onSet }) => (
    <div className="ui-list-row gov-rule">
        <div>
            <Clamp text={rule.text} />
            <span className="ui-meta">
                {rule.source}{rule.line ? `:${rule.line}` : ''}{rule.mode === 'off' ? '' : ` · ${CHECKED[rule.checked]}`}
                {rule.chosen && <> · set by a person, <button type="button" className="ui-link" disabled={disabled} onClick={() => onSet(null)}>back to its wording</button></>}
            </span>
        </div>
        <Segmented label={`What breaking this rule does: ${rule.text.slice(0, 60)}`} disabled={disabled} value={rule.mode} options={MODES} onChange={value => onSet(value as RuleMode)} />
    </div>
);

const Accepted: React.FC<{ breaks: AcceptedBreak[] }> = ({ breaks }) => (
    <div className="ui-card-body gov-accepted">
        <strong>Breaks a person accepted</strong>
        {breaks.map(b => (
            <div key={b.key}>
                <span>{b.reason} <span className="gov-dim">· {b.by}, {new Date(b.at).toLocaleDateString()}</span></span>
                <small className="gov-note"><span className="ui-mono">{b.file}</span>: <span className="ui-mono">{b.code}</span> · {b.source}: {b.text.slice(0, 120)}</small>
            </div>
        ))}
    </div>
);

interface TeamRulesProps { data: TeamRulesData; canWrite: boolean; saving: boolean; problem: string | null; diff: string | null; onSet: (id: string, mode: RuleMode | null) => void }

export const TeamRulesCard: React.FC<TeamRulesProps> = ({ data, canWrite, saving, problem, diff, onSet }) => {
    const [query, setQuery] = React.useState('');
    const shown = data.rules.filter(r => matchesQuery(`${r.text} ${r.source}`, query));
    const paged = usePaged(shown, { resetKey: query, storageKey: 'governance:rules' });
    if (data.rules.length === 0) return <Card title="Rules your team wrote"><Empty>None found. Rigour reads AGENTS.md, CLAUDE.md, REVIEW.md, Cursor rules and Copilot instructions.</Empty></Card>;
    const stops = data.rules.filter(r => r.mode === 'stop').length;
    return (
        <Card title="Rules your team wrote" meta={`${plural(data.rules.length, 'rule')} · ${stops} stop the work`} flush>
            <div className="ui-card-body">
                <small className="gov-note">
                    A rule worded as an order (must, never, do not) stops the work when it is broken; the rest are only said. Change that here, and commit <span className="ui-mono">rigour.yml</span> so it holds for the team.
                    A rule's words are changed in its own file, which every agent reads.{!canWrite && ' Open Studio from the link the terminal printed to change them.'}
                </small>
                {data.rules.length > 5 && <FilterBar query={query} onQuery={setQuery} placeholder="Search rules" matching={shown.length} noun={['rule', 'rules']} />}
                {problem && <div><Chip tone="bad">not saved</Chip> <span className="gov-note">{problem}</span></div>}
                {diff && <TeamDiff diff={diff} />}
            </div>
            <div className="ui-list">{paged.items.map(r => <RuleRow key={r.id} rule={r} disabled={!canWrite || saving} onSet={mode => onSet(r.id, mode)} />)}</div>
            <Pager paged={paged} label="rules" />
            {data.accepted.length > 0 && <Accepted breaks={data.accepted} />}
        </Card>
    );
};
