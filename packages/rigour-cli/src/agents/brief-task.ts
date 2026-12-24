/**
 * When an agent is briefed for its task: at a session's first prompt, at a prompt that starts another piece of work
 * (new-task.ts), again once its context was shortened, and, in short, when a subagent starts. What a session was told
 * already is not told twice (session-memory.ts), and nothing is said when nothing is new.
 */
import { briefReview, briefingText, briefTask, goalMeaning, refreshAutomaticIndex, shortBriefingText, type ReviewedChange } from '@rigour-labs/core';
import { hookProfileConflict } from '@rigour-labs/core/profile';
import { briefSettings, gitOut, repositoryTopOf, type BriefSettings } from './brief-settings.js';
import type { AgentEvent } from './event.js';
import { lookForHabitsInBackground } from './habits-look.js';
import type { Part } from './moments.js';
import { branchSays, namesSomething, startsNewWork } from './new-task.js';
import { reviewedBy } from './review-prompt.js';
import type { Say } from './say.js';
import { Session } from './session-memory.js';
import { fetchTeamInBackground } from './team-fetch.js';

const NEW_WORK = 'A new task in this session: what Rigour knows about it beyond what you were told before.';
const AGAIN = 'Your context was shortened, so here is the briefing for your task again.';
/** Branches whose names say nothing about the work on them. */
const SHARED_BRANCH = /^(?:main|master|trunk|develop|development|next|dev)$/;
/** How much of a later prompt is kept: enough to know its words again. */
const SAID_MAX = 300;

interface Here { root: string; settings: BriefSettings; session: Session; branch?: string }

/** The repository and session an event is about; undefined where nothing is briefed. A string: why another profile's repository gets none. */
async function hereOf(event: AgentEvent): Promise<Here | string | undefined> {
    const root = event.session ? repositoryTopOf(event.cwd) : undefined;
    if (!root) return undefined;
    const settings = await briefSettings(root);
    if (settings.off) return undefined;
    const session = new Session(root, event.session);
    const conflict = session.memory.briefed ? null : hookProfileConflict(root);
    return conflict || { root, settings, session, branch: gitOut(root, ['symbolic-ref', '--short', '-q', 'HEAD']) };
}

const branchWords = (branch?: string): string => (branch && !SHARED_BRANCH.test(branch) ? branch.replace(/[/_-]+/g, ' ') : '');

/** Briefs and remembers it. `goal`: undefined for what the branch's name says. */
async function briefFor(event: AgentEvent, here: Here, work: { goal?: string; lead?: string; again?: boolean }): Promise<Say | undefined> {
    const { root, settings, session, branch } = here;
    await fetchTeamInBackground(root); // for the next one: the prompt never waits for the network
    lookForHabitsInBackground(root); // nor for a look at every file
    await refreshAutomaticIndex(root).catch(() => 0); // what a pull brought since the last briefing counts too
    const meaning = await goalMeaning(root, work.goal);
    const briefing = briefTask(root, {
        goal: work.goal, ...(meaning ? { meaning } : {}), limit: settings.max, session: event.session, agent: event.tool, given: work.again ? new Set() : session.memory.given,
        ...(settings.lessons ? { lessons: settings.lessons } : {}),
    });
    session.tell(...(work.again ? [] : [{ goal: (work.goal ?? branchWords(branch)).slice(0, 2000), ...(branch ? { branch } : {}) }]), { given: briefing.items.map(item => item.id) });
    const text = briefingText(briefing);
    return text ? { context: [work.lead ? `${work.lead}\n\n${text}` : text] } : undefined;
}

/** What a prompt is to be briefed for; undefined when it goes on with the work in hand, which is then remembered. */
function workAt(prompt: string, { session, branch }: Here): { goal?: string; lead?: string; again?: boolean } | undefined {
    const { memory } = session;
    const says = namesSomething(prompt);
    if (!memory.briefed) return memory.copied && !says ? undefined : { ...(says ? { goal: prompt } : {}) };
    if (startsNewWork(prompt, memory.work)) return { goal: prompt, lead: NEW_WORK };
    if (branch && memory.branch !== branch) {
        // The branch says what the work is; one cut for the work in hand, or going back to main, changes nothing.
        if (branchWords(branch) && !branchSays(branch, memory.work)) return { lead: NEW_WORK };
        session.tell({ branch });
    }
    if (memory.due) return { goal: memory.work.said, lead: AGAIN, again: true };
    if (says) session.tell({ said: prompt.slice(0, SAID_MAX) });
    return undefined;
}

/** The team's word on a change, for the agent's own review of it. */
function forReview(root: string, change: ReviewedChange, settings: BriefSettings): Say | undefined {
    const text = briefReview(root, change, settings.lessons ? { lessons: settings.lessons } : {});
    return text ? { context: [text] } : undefined;
}

export const briefAtPrompt: Part = async event => {
    const here = await hereOf(event);
    if (!here || typeof here === 'string') return here ? { context: [here] } : undefined; // never from another profile's state
    const { session, root, settings } = here;
    const change = reviewedBy(event.tool, event.prompt ?? '', root);
    if (change || session.memory.reviewing) session.tell({ reviewing: change ?? null });
    if (change) return forReview(root, change, settings); // the review is not the session's task: what that was told stays
    const work = workAt(event.prompt ?? '', here);
    return work && briefFor(event, here, work);
};

/** The task's briefing, where a shortened context lost it and no prompt came since. */
export async function briefIfDue(event: AgentEvent, root: string, session: Session): Promise<Say | undefined> {
    const settings = await briefSettings(root);
    return settings.off ? undefined : briefFor(event, { root, settings, session }, { goal: session.memory.work.said, lead: AGAIN, again: true });
}

/** The rules that stop the work, for the task in hand or, with none yet, the branch. */
function shortFor(event: AgentEvent, { root, settings, session }: Here): Say | undefined {
    const goal = session.memory.work.said;
    const text = shortBriefingText(briefTask(root, { ...(goal ? { goal } : {}), limit: settings.max, session: event.session, agent: event.tool, short: true }));
    return text ? { context: [text] } : undefined;
}

export const briefHelper: Part = async event => {
    const here = await hereOf(event);
    if (!here || typeof here === 'string') return undefined;
    // Claude Code reviews in a helper, which is told nothing of what the prompt added to the main conversation.
    const { reviewing } = here.session.memory;
    return (reviewing && forReview(here.root, reviewing, here.settings)) || shortFor(event, here);
};

/**
 * A session's start. A context shortened loses the briefing and keeps the task; one cleared loses both; a resumed one
 * holds what it was told, and so does a copy of another session. A new one is briefed at its first prompt.
 */
export const briefAtStart: Part = async event => {
    const here = await hereOf(event);
    if (!here || typeof here === 'string') return undefined;
    const { session } = here;
    if (event.source === 'clear') session.tell({ forgot: 'all' });
    if (event.source === 'fork' && !session.memory.briefed) session.tell({ copied: true });
    if (event.source === 'compact' && session.memory.briefed) {
        session.tell({ forgot: 'context' });
        // Cursor tells before it shortens, and adds nothing then: the next prompt or edit carries the briefing.
        if (event.name === 'preCompact') return void session.tell({ due: true });
        return briefFor(event, here, { goal: session.memory.work.said, lead: AGAIN, again: true });
    }
    // Some Cursor versions pass on only what a session's start adds, others only what a prompt adds: a branch's rules go
    // out here in short, and count as not told.
    return event.name === 'sessionStart' && branchWords(here.branch) ? shortFor(event, here) : undefined;
};
