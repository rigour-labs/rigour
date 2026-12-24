/**
 * An edit outside the plan a person approved is stopped before it runs. Where the agent's own prompt can ask the person
 * (Claude Code), it does, and the call running afterwards is their yes; elsewhere it is refused, and the question waits
 * for them in the chat, Studio or a terminal. The first edit of a file in a session is told which step it is for.
 */
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import {
    allowFiles, askForFiles, changePlan, changeSession, fileReminder, inEarlierPlan, nearsMark, outsidePlan, personOf, planPlace, planSession, roundSize, sizeNotice, someOf, wroteUnder,
    type Outside, type PlanHere,
} from '@rigour-labs/core';
import { filesWrittenSince } from '../commands/shell-writes.js';
import type { AgentEvent } from './event.js';
import { joinSays, type Part } from './moments.js';
import { askAgain, planAt, showQuestions } from './plan-say.js';
import { seenInSession } from './plan-seen.js';
import { canAskPerson, type Say } from './say.js';

/** git moves files between commits by these: what they write is not the agent's edit. */
const GIT_MOVES = /\bgit\s+(?:-\S+\s+)*(?:merge|pull|rebase|checkout|switch|stash|cherry-pick|revert|restore|reset|am|worktree|clone)\b/;

interface Placed { here: PlanHere; files: string[] }

/** The event's files under the plan of the checkout each is in, named from its top. */
function placed(event: AgentEvent, files: string[]): Placed[] {
    const byTop = Map.groupBy(files, file => planPlace(file)?.top ?? '');
    return [...byTop].flatMap(([top, own]) => {
        const here = top ? planAt(event, top) : undefined;
        return here ? [{ here, files: own.map(file => path.relative(top, file).split(path.sep).join('/')) }] : [];
    });
}

const why = (o: Outside): string => (o.excluded ? `${o.file} is what the plan leaves out ("${o.excluded}")` : `${o.file} is not in the plan`);

/** What the person reads in the agent's own prompt. */
function personPrompt(here: PlanHere, outside: Outside[]): string {
    const earlier = outside.filter(o => inEarlierPlan(here, o.file)).map(o => o.file);
    return [
        `Rigour: ${outside.map(why).join('; ')}. You approved it for ${here.branch}: "${here.plan.content.goal}".`,
        ...(earlier.length ? [`An earlier plan of this branch had ${someOf(earlier)}; this one replaced it.`] : []),
        `Yes lets the AI change ${outside.length === 1 ? 'it' : 'them'} for the rest of this plan. No keeps ${outside.length === 1 ? 'it' : 'them'} out.`,
    ].join('\n');
}

function refusal(event: AgentEvent, here: PlanHere, outside: Outside[], asked: boolean): string {
    const names = outside.map(o => o.file);
    if (!asked) return `Not written: the person said no to changing ${someOf(names)} under the plan for ${here.branch}. Do without it, or tell them why the plan cannot be done without it.`;
    return [
        `Not written: ${outside.map(why).join('; ')}. The plan a person approved for ${here.branch}: "${here.plan.content.goal}".`,
        `The person has been asked. They answer ${event.tool === 'cursor' ? '' : 'here, '}in Studio (rigour studio) or in their terminal (rigour answer): tell them so. Go on with the rest of the plan meanwhile, and do not write it another way.`,
        `When one reason needs several files, ask for all of them at once: rigour plan add ${names[0]} <others> --why "<reason>".`,
    ].join('\n');
}

/** Says it once per file and session where the team chose to be told and not stopped. */
function warned(event: AgentEvent, here: PlanHere, outside: Outside[]): Say | undefined {
    const key = (o: Outside) => `${here.plan.id}:outside:${o.file}`;
    const { given } = planSession(here.top, event.session);
    const fresh = outside.filter(o => !given.includes(key(o)));
    if (!fresh.length) return undefined;
    changeSession(here.top, event.session, session => { session.given.push(...fresh.map(key)); });
    const said = `${fresh.map(why).join('; ')} ("${here.plan.content.goal}").`;
    return { context: [`${said} Say why you change it, or leave it.`], toPerson: `Rigour: ${said}` };
}

function stopOutside(event: AgentEvent, here: PlanHere, outside: Outside[]): Say | undefined {
    if (here.plan.settings.guard === 'warn') return warned(event, here, outside);
    if (outside.every(o => o.refused)) return { deny: refusal(event, here, outside, false) };
    if (canAskPerson(event) && event.call && event.session) {
        const call = event.call;
        changeSession(here.top, event.session, session => { session.asked[call] = outside.map(o => o.file); });
        return { ask: personPrompt(here, outside) };
    }
    const question = askForFiles(here, outside.map(o => o.file));
    return { deny: refusal(event, here, outside, !!question), ...(question ? showQuestions(event) : {}) };
}

/** The step of each file this session has not edited yet. */
function firstEdits(event: AgentEvent, here: PlanHere, files: string[]): Say | undefined {
    if (!event.session) return undefined;
    const key = (file: string) => `${here.plan.id}:${file}`;
    const { given } = planSession(here.top, event.session);
    const fresh = files.filter(file => !given.includes(key(file)));
    if (!fresh.length) return undefined;
    changeSession(here.top, event.session, session => { session.given.push(...fresh.map(key)); });
    const lines = fresh.slice(0, 3).map(file => fileReminder(here, file)).filter(Boolean);
    return lines.length ? { context: lines } : undefined;
}

const textOf = (file: string): string => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };
const committed = (top: string, file: string): string => spawnSync('git', ['show', `HEAD:${file}`], { cwd: top, encoding: 'utf8', timeout: 5000 }).stdout ?? '';

/** What an edit takes out of the file: the text it replaces where it says so, else all that is there. */
function replacedBy(event: AgentEvent, file: string): string {
    const edits = [event.input, ...(Array.isArray(event.input.edits) ? event.input.edits as Array<Record<string, unknown>> : [])].map(edit => edit?.old_string).filter((old): old is string => typeof old === 'string');
    return edits.length ? edits.join('\n') : textOf(file);
}

/** Before an edit. */
export const guardEdit: Part = event => {
    // In plan mode nothing of the repository is written but the plan's own file.
    if (event.mode === 'plan') return undefined;
    return joinSays(placed(event, event.files).map(({ here, files }) => {
        const outside = outsidePlan(here, files, file => ({ added: event.written, removed: replacedBy(event, path.join(here.top, file)) }));
        return (outside.length ? stopOutside(event, here, outside) : firstEdits(event, here, files)) ?? {};
    }));
};

/** Says once when the round passes what a person reviews well. git is asked only when what was written could have passed it. */
function sizeSay(event: AgentEvent, here: PlanHere, files: string[], written: string): Say | undefined {
    if (!event.session) return undefined;
    const about = changeSession(here.top, event.session, session => {
        session.wrote += written.split('\n').length;
        session.touched = [...new Set([...session.touched, ...files])];
        return { lines: session.size.lines + session.wrote, files: session.size.files + session.touched.length };
    });
    const size = nearsMark(here.plan, about) ? roundSize(here) : undefined;
    if (!size) return undefined;
    changeSession(here.top, event.session, session => { Object.assign(session, { size: { lines: size.lines, files: size.files }, wrote: 0, touched: [] }); });
    const notice = sizeNotice(here.plan, size);
    if (!notice) return undefined;
    changePlan(here.top, here.branch, plan => { plan.sizeSaid = { from: size.from, level: notice.level }; });
    return { context: [notice.text], toPerson: `Rigour: ${notice.text}` };
}

/** After an edit: a call that ran after its question is the person's yes to what it asked. */
export const afterEdit: Part = async event => joinSays(await Promise.all(placed(event, event.files).map(async ({ here, files }, i) => {
    wroteUnder(here, files);
    const asked = i === 0 && event.call && event.session ? planSession(here.top, event.session).asked[event.call] : undefined;
    if (asked && files.some(file => asked.includes(file))) {
        changeSession(here.top, event.session, session => { delete session.asked[event.call!]; });
        if (!await seenInSession(event)) {
            const question = askForFiles(here, asked);
            return question ? askAgain(event, here.top, [question]) : {};
        }
        allowFiles(here, asked, { by: personOf(here.top), via: 'chat' });
        return joinSays([{ context: [`The person said yes: ${someOf(asked)} is part of the plan now.`] }, sizeSay(event, here, files, event.written) ?? {}]);
    }
    return sizeSay(event, here, files, event.written) ?? {};
})));

/** After a command: what it wrote outside the plan, and the question a `rigour plan` command put to the person. */
export const afterCommand: Part = event => {
    const command = event.command ?? '';
    if (/\bplan\b/.test(command) && /rigour|bin\.js/.test(command)) return showQuestions(event);
    const here = GIT_MOVES.test(command) ? undefined : planAt(event);
    const call = event.call ?? event.session;
    const written = here && call ? filesWrittenSince(here.top, call, true, true) : undefined;
    if (!here || !written?.length) return undefined;
    const files = written.map(file => path.relative(here.top, file).split(path.sep).join('/'));
    wroteUnder(here, files);
    const outside = outsidePlan(here, files, file => ({ added: textOf(path.join(here.top, file)), removed: committed(here.top, file) }));
    if (!outside.length) return sizeSay(event, here, files, '');
    const names = outside.map(o => o.file);
    return { context: [`That command changed ${someOf(names)}, outside the plan a person approved for ${here.branch}. Undo it now, or ask them: rigour plan add ${names.slice(0, 5).join(' ')} --why "<reason>".`] };
};
