/**
 * What an agent says it is working on (`rigour_agent_register`), as a courtesy to the others: writing into files another
 * live claim holds is said, never refused. A lock is an operator's to set (`.rigour/operator-scopes.json`, an exact
 * grant); without one, agents working side by side tell each other, and a person decides who waits.
 *
 * The MCP server that takes a claim is not told which session asked, and the edit hook is not told the agent's id: a
 * claim belongs to the first session that writes into it, and every later edit there by that session is its own.
 */
import fs from 'fs';
import path from 'path';
import { withFileLock, writeJsonAtomic } from '../utils/file-lock.js';
import { localStatePath } from '../utils/local-state.js';
import { isPathInScope, type AgentScopeRecord } from './scope-enforcement.js';

const FILE = 'agent-session.json';
const HOUR_MS = 60 * 60 * 1000;
/** A working day with its breaks: a claim outlives lunch and a long test run, and an agent that crashed holds nothing the next morning. */
const IDLE_MS = 8 * HOUR_MS;
/** How often an edit renews its claim: the file is written at most this often. */
const RENEW_MS = 10 * 60 * 1000;

export interface ScopeClaim extends AgentScopeRecord {
    /** The session that wrote into it first. */
    session?: string;
    registeredAt?: string;
    lastCheckpoint?: string;
    lastWrite?: string;
}

export interface Writer { agentId?: string; session?: string }

type ClaimTimes = Partial<Record<'registeredAt' | 'lastCheckpoint' | 'lastWrite' | 'lastActivity', string | Date>> & { scopeGrantRef?: string };

const lastSeen = (claim: ClaimTimes): number =>
    Math.max(0, ...[claim.registeredAt, claim.lastCheckpoint, claim.lastWrite, claim.lastActivity].map(at => (at ? new Date(at).getTime() || 0 : 0)));

/** Whether a claim still counts: used in the last working day. One with no time on it does, and one an operator's grant backs follows the grant. */
export function isLiveClaim(claim: ClaimTimes, now = Date.now()): boolean {
    const seen = lastSeen(claim);
    return !!claim.scopeGrantRef || seen === 0 || now - seen < IDLE_MS;
}

/** Whether an operator locked this checkout's scopes: then a write needs its agent's own scope (evaluateWriteScope), as documented. */
export function operatorLocks(cwd: string, claims: AgentScopeRecord[]): boolean {
    return !!process.env.RIGOUR_SCOPE_SESSION_KEY || claims.some(claim => claim.scopeGrantRef)
        || (claims.length > 0 && fs.existsSync(path.join(cwd, '.rigour', 'operator-scopes.json')));
}

function readClaims(file: string): { agents: ScopeClaim[] } & Record<string, unknown> {
    try {
        const read = JSON.parse(fs.readFileSync(file, 'utf8'));
        return { ...read, agents: Array.isArray(read?.agents) ? read.agents.filter((a: Partial<ScopeClaim> | null) => typeof a?.agentId === 'string' && Array.isArray(a.taskScope)) : [] };
    } catch {
        return { agents: [] };
    }
}

const isWriters = (claim: ScopeClaim, writer: Writer) => (!!writer.agentId && claim.agentId === writer.agentId) || (!!writer.session && claim.session === writer.session);

/** Marks the writer's own claims on `file` as used, taking one nobody has written into yet. True when the store has to be written. */
function useOwnClaims(claims: ScopeClaim[], file: string, writer: Writer, now: number): boolean {
    let changed = false;
    for (const claim of claims.filter(c => isPathInScope(file, c.taskScope))) {
        const takes = !claim.session && !!writer.session && (!writer.agentId || writer.agentId === claim.agentId);
        if (!takes && !(isWriters(claim, writer) && now - lastSeen(claim) >= RENEW_MS)) continue;
        Object.assign(claim, { lastWrite: new Date(now).toISOString() }, takes ? { session: writer.session } : {});
        changed = true;
    }
    return changed;
}

/** `2 h ago`, for a claim someone has to weigh. */
function ago(ms: number): string {
    const minutes = Math.max(1, Math.round(ms / 60_000));
    return minutes < 60 ? `${minutes} min ago` : `${Math.round(minutes / 60)} h ago`;
}

/** Who else holds `file`, in words for the agent that just wrote it; nothing when nobody does. Renews the writer's own claims. */
export function claimNotices(cwd: string, files: string[], writer: Writer, now = Date.now()): Array<{ file: string; message: string }> {
    const store = localStatePath(cwd, FILE);
    const live = readClaims(store).agents.filter(claim => isLiveClaim(claim, now));
    if (!live.some(claim => files.some(file => isPathInScope(file, claim.taskScope)))) return [];
    if (files.some(file => useOwnClaims(live.map(claim => ({ ...claim })), file, writer, now))) {
        withFileLock(store, 'the claimed scopes', () => {
            const current = readClaims(store);
            for (const file of files) useOwnClaims(current.agents.filter(claim => isLiveClaim(claim, now)), file, writer, now);
            writeJsonAtomic(store, current);
        });
    }
    const claims = readClaims(store).agents.filter(claim => isLiveClaim(claim, now) && !isWriters(claim, writer));
    return files.flatMap(file => claims.filter(claim => isPathInScope(file, claim.taskScope)).map(claim => ({
        file,
        message: `agent "${claim.agentId}" claimed this file (${claim.taskScope.join(', ')}) at ${claim.registeredAt ?? 'an unknown time'}, last active ${ago(now - lastSeen(claim))}. You may both be changing it: read it again before you go on, and tell the person if your work overlaps.`,
    })));
}
