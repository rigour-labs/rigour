/** The plan a person approved for the checked-out branch, in short and read-only: `rigour plan` shows all of it. */
import React from 'react';
import { ago, inlineCode, plural } from './storyData';
import { Card, Chip } from './ui';

export interface ShownPlan {
    goal: string;
    branch: string;
    by: string;
    at: string;
    /** Whether an edit outside it is stopped, or only said. */
    stops: boolean;
    /** Why it no longer holds. */
    ended?: string;
    steps: Array<{ id: number; text: string; done: boolean }>;
    files: string[];
    notIncluded: string[];
    /** Files a person let in since. */
    added: string[];
    /** What the last finish left open. */
    open: string[];
}

const STEPS_SHOWN = 8;
const FILES_SHOWN = 6;

const inShort = (names: string[], max: number): string => names.slice(0, max).join(', ') + (names.length > max ? ` and ${names.length - max} more` : '');

export const PlanCard: React.FC<{ plan: ShownPlan }> = ({ plan }) => {
    const more = plan.steps.length - STEPS_SHOWN;
    const lines: Array<[string, string]> = [
        ['Files', plan.files.length ? inShort(plan.files, FILES_SHOWN) : 'none named, so no edit is stopped'],
        ['Added with a yes', inShort(plan.added, FILES_SHOWN)],
        ['Not included', plan.notIncluded.join('; ')],
        ['Still open', plan.open.join('; ')],
    ];
    return (
        <Card title="The approved plan" meta={plan.branch}>
            <div className="st-row">
                <Chip tone={plan.ended ? 'plain' : 'ok'}>{plan.ended ? `ended: ${plan.ended}` : plan.stops ? 'in force' : 'in force, only said'}</Chip>
                <span className="st-sub">approved by {plan.by} · {ago(plan.at)}</span>
            </div>
            <div className="week-need-title">{inlineCode(plan.goal)}</div>
            <ol className="week-steps">
                {plan.steps.slice(0, STEPS_SHOWN).map(step => <li key={step.id} value={step.id}>{inlineCode(step.text)} <span className="st-sub">{step.done ? '· started or done' : '· nothing yet'}</span></li>)}
            </ol>
            {more > 0 && <span className="st-sub">and {plural(more, 'more step')}</span>}
            {lines.filter(([, text]) => text).map(([label, text]) => <div className="week-plan-line" key={label}><span className="ui-label">{label}</span><span>{inlineCode(text)}</span></div>)}
        </Card>
    );
};
