/**
 * The questions Rigour has for a person (core person/questions.ts), at the head of the one "Needs you" list: a lesson, a
 * habit, a clearer wording, a plan, something outside it, a loosened setting. Each says what it rests on and what a yes
 * puts in place; the answer is the same one `rigour answer` gives.
 */
import React, { useState } from 'react';
import { studioWrite } from '../studioWrite';
import { ago, inlineCode } from './storyData';
import { Chip, Clamp } from './ui';

export interface OpenQuestion {
    id: string;
    kind: string;
    ask: string;
    evidence: string[];
    /** The words a yes puts in place. */
    proposal?: string;
    /** The wording a rule has now, to read the proposed one against. */
    old?: string;
    at: string;
}

const KIND_WORDS: Record<string, string> = {
    lesson: 'from your change', habit: 'a habit of your team', wording: 'a clearer rule', plan: 'a plan', 'plan-extra': 'outside the plan', setting: 'a looser setting', dismissal: 'a finding',
};
/** What a yes does, where the question carries no words of its own for it. */
const YES_DOES: Record<string, string> = {
    lesson: 'Every agent is told to do it your way.', 'plan-extra': 'It becomes part of the plan, and the agent goes on.', setting: 'This checkout may go below your team\'s setting.',
};

/** A rule's wording now and as proposed, side by side; one above the other on a narrow screen. */
const Wordings: React.FC<{ old: string; proposal: string }> = ({ old, proposal }) => (
    <div className="week-wordings">
        <div><div className="ui-label">Now</div><div>{inlineCode(old)}</div></div>
        <div><div className="ui-label">After a yes</div><div>{inlineCode(proposal)}</div></div>
    </div>
);

/** What a yes puts in place: a plan as it was written, folded away; anything else in its own words. */
const Proposal: React.FC<{ question: OpenQuestion }> = ({ question: { kind, proposal, old } }) => {
    if (proposal && old !== undefined) return <Wordings old={old} proposal={proposal} />;
    if (proposal && kind === 'plan') return <details className="week-plan-text"><summary>The plan as it was written</summary><pre>{proposal}</pre></details>;
    const does = proposal ?? YES_DOES[kind];
    return does ? <div className="week-yes"><span className="ui-label">A yes puts in place</span><Clamp text={does} lines={3} /></div> : null;
};

export const QuestionCard: React.FC<{ question: OpenQuestion; onAnswered: (said: string) => void }> = ({ question, onAnswered }) => {
    const [reason, setReason] = useState('');
    const [busy, setBusy] = useState(false);
    const [failed, setFailed] = useState<string | null>(null);
    const answer = async (given: 'yes' | 'no') => {
        setBusy(true);
        const res = await studioWrite('/api/answer', 'POST', JSON.stringify({ id: question.id, answer: given, ...(reason.trim() ? { reason: reason.trim() } : {}) })).catch(() => undefined);
        const said: { did?: string; error?: string } = await res?.json().catch(() => ({})) ?? {};
        setBusy(false);
        if (res?.ok) return onAnswered(`${given === 'yes' ? 'Yes' : 'No'} recorded.${said.did ? ` ${said.did}` : ''}`);
        setFailed(said.error ?? 'Open Studio from the link in your terminal and try again.');
    };
    return (
        <div className="week-need">
            <div className="st-row"><Chip tone="info">{KIND_WORDS[question.kind] ?? question.kind}</Chip><span className="st-sub">asked {ago(question.at)}</span></div>
            <div className="week-need-title">{inlineCode(question.ask)}</div>
            {question.evidence.length > 0 && <ul className="week-evidence">{question.evidence.map((line, i) => <li key={i}>{inlineCode(line)}</li>)}</ul>}
            <Proposal question={question} />
            <div className="week-need-actions">
                <button className="st-btn primary" disabled={busy} onClick={() => answer('yes')} type="button">Yes</button>
                <button className="st-btn" disabled={busy} onClick={() => answer('no')} type="button">No</button>
                <input className="week-reason" value={reason} onChange={e => setReason(e.target.value)} placeholder="Why (optional)" aria-label="Why, if you want to say" />
                {failed && <span className="st-sub" role="alert">Not recorded. {failed}</span>}
            </div>
        </div>
    );
};
