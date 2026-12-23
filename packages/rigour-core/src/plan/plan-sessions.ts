/**
 * What each agent session has been told and asked about the plan: the files whose step it was given, the calls that
 * wait for the person's yes in the agent's own prompt, the questions whose code the person has seen. Kept beside the
 * plans, and forgotten with the oldest sessions.
 */
import { changePersonFile, readPersonFile } from '../person/person-dir.js';

const FILE = 'plan-sessions.json';
const SESSIONS_KEPT = 100;
const CALLS_KEPT = 50;

interface Session {
    at: string;
    /** `<plan id>:<file>`, once its step was given. */
    given: string[];
    /** A call's id and what the person was asked in the tool's prompt: the call running is their yes. */
    asked: Record<string, string[]>;
    /** Questions shown to the person in this chat, by id. */
    shown: string[];
    /** The round's size when it was last measured, and what the session has written since: git is asked again only when the two could pass the mark. */
    size: { lines: number; files: number };
    wrote: number;
    touched: string[];
}

const usable = (read: unknown): Record<string, Session> | undefined => {
    const all = (read as { sessions?: unknown } | null)?.sessions;
    return all && typeof all === 'object' ? all as Record<string, Session> : undefined;
};
const readAll = (cwd: string): Record<string, Session> => readPersonFile(cwd, FILE, usable, {});
const empty = (): Session => ({ at: '', given: [], asked: {}, shown: [], size: { lines: 0, files: 0 }, wrote: 0, touched: [] });

export const planSession = (cwd: string, id: string): Session => readAll(cwd)[id] ?? empty();

export function changeSession<R>(cwd: string, id: string, change: (session: Session) => R): R {
    return changePersonFile(cwd, FILE, () => ({ version: 1, sessions: readAll(cwd) }), store => {
        const session = store.sessions[id] ??= empty();
        const result = change(session);
        session.at = new Date().toISOString();
        const calls = Object.keys(session.asked);
        for (const call of calls.slice(0, Math.max(0, calls.length - CALLS_KEPT))) delete session.asked[call];
        const oldest = Object.keys(store.sessions).sort((a, b) => store.sessions[b].at.localeCompare(store.sessions[a].at)).slice(SESSIONS_KEPT);
        for (const old of oldest) delete store.sessions[old];
        return result;
    });
}
