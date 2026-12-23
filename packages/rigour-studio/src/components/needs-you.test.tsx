// @vitest-environment jsdom
/** The "Needs you" list: Rigour's questions with the open findings in one list, a person's answer, and the approved plan. */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OpenQuestion } from './NeedQuestions';
import type { ShownPlan } from './PlanCard';
import type { WeekData } from './WeekParts';
import { WeekView } from './WeekView';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const at = new Date(Date.now() - 3600_000).toISOString();
const habit: OpenQuestion = { id: 'h1', kind: 'habit', ask: '40 of 41 files import `http` from `@/lib/http`. Is that how your team wants it?', evidence: ['Does: src/a.ts', 'Does not: src/z.ts'], proposal: 'Import `http` from `@/lib/http`.', at };
const wording: OpenQuestion = { id: 'w1', kind: 'wording', ask: 'Say this rule more clearly?', evidence: [], old: 'Jobs should be safe.', proposal: 'Every job must take the lock.', at };
const planAsked: OpenQuestion = { id: 'p1', kind: 'plan', ask: 'Keep the work to this plan?', evidence: ['1. Write it'], proposal: '# Sync\n\n1. Write it', at };
const outside: OpenQuestion = { id: 'x1', kind: 'plan-extra', ask: 'Let the AI also change src/b.ts?', evidence: [], at };
const plan: ShownPlan = { goal: 'Keep the sync state', branch: 'feat/sync', by: 'pat@example.com', at, stops: true, steps: [{ id: 1, text: 'Write it', done: true }, { id: 2, text: 'Read it', done: false }], files: ['src/a.ts'], notIncluded: ['The dashboard'], added: [], open: [] };
const week = (patch: Partial<WeekData>): WeekData => ({ recordingSince: null, needs: [], stories: [], stopped: { total: 0, fixed: 0, byStage: { edit: 0, review: 0, stop: 0, pr: 0 } }, agentSaidDone: 0, raised: 0, overruled: 0, ...patch });

let container: HTMLDivElement;
let root: Root;
let posts: Array<{ url: string; body: unknown }>;
let reply: { ok: boolean; body: unknown };

beforeEach(() => {
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
    posts = [];
    reply = { ok: true, body: { did: 'Agents are told from now on.' } };
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
        if (init?.method !== 'POST') return { ok: false, status: 404, json: async () => ({}) };
        posts.push({ url, body: JSON.parse(String(init.body)) });
        return { ok: reply.ok, json: async () => reply.body };
    });
});
afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
});

const show = (data: WeekData, onDone = () => undefined) => act(async () => { root.render(<WeekView data={data} weeks={null} intro={false} onHideIntro={() => undefined} onDone={onDone} onNavigate={() => undefined} />); });
const text = () => container.textContent ?? '';
const button = (label: string) => [...container.querySelectorAll('button')].find(b => b.textContent === label)!;

describe('the "Needs you" list', () => {
    it('holds the questions and the open findings, counted together', async () => {
        await show(week({ questions: [habit, outside], needs: [{ file: 'src/c.ts', rule: 'dead-code', title: 'Unused export', openedAt: at }] }));
        expect(text()).toContain('2 questions and 1 finding need you.');
        expect([...container.querySelectorAll('.ui-kpi')].at(-1)!.textContent).toContain('Needs you3');
        expect(container.querySelectorAll('.week-need')).toHaveLength(3);
        expect(text()).toContain('Does not: src/z.ts');
        expect(text()).toContain('Import http from @/lib/http.');
        expect(text()).toContain('It becomes part of the plan, and the agent goes on.');
    });

    it('shows a rule\'s wording now beside the proposed one, and a plan as it was written', async () => {
        await show(week({ questions: [wording, planAsked] }));
        expect([...container.querySelectorAll('.week-wordings > div')].map(d => d.textContent)).toEqual(['NowJobs should be safe.', 'After a yesEvery job must take the lock.']);
        expect(container.querySelector('.week-plan-text pre')!.textContent).toBe('# Sync\n\n1. Write it');
    });

    it('sends the answer with the reason, says what it did, and reads the list again', async () => {
        const onDone = vi.fn();
        await show(week({ questions: [habit] }), onDone);
        const reason = container.querySelector('.week-reason') as HTMLInputElement;
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(reason, ' since May ');
            reason.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await act(async () => button('Yes').click());
        expect(posts).toEqual([{ url: '/api/answer', body: { id: 'h1', answer: 'yes', reason: 'since May' } }]);
        expect(onDone).toHaveBeenCalledOnce();
        await show(week({ questions: [] }), onDone);
        expect(container.querySelector('[role="status"]')!.textContent).toBe('Yes recorded. Agents are told from now on.');
        expect(text()).toContain('Nothing needs you.');
    });

    it('says why an answer was refused, and keeps the question', async () => {
        reply = { ok: false, body: { error: 'This Studio was started by Claude Code.' } };
        const onDone = vi.fn();
        await show(week({ questions: [habit] }), onDone);
        await act(async () => button('No').click());
        expect(container.querySelector('[role="alert"]')!.textContent).toContain('This Studio was started by Claude Code.');
        expect(onDone).not.toHaveBeenCalled();
    });
});

describe('the approved plan', () => {
    it('shows its goal, steps, files and what is left out, and nothing to press', async () => {
        await show(week({ plan }));
        const card = [...container.querySelectorAll('.ui-card')].find(c => c.textContent!.includes('The approved plan'))!;
        for (const said of ['in force', 'approved by pat@example.com', 'Keep the sync state', 'Read it · nothing yet', 'src/a.ts', 'The dashboard']) expect(card.textContent).toContain(said);
        expect(card.querySelectorAll('button, input')).toHaveLength(0);
        await show(week({ plan: { ...plan, ended: 'the branch is merged' } }));
        expect(text()).toContain('ended: the branch is merged');
        await show(week({}));
        expect(text()).not.toContain('The approved plan');
    });
});
