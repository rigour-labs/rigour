/**
 * One-time arbitration tokens — bind a Studio approve/reject to the MCP process that asked.
 *
 * The token lives only in the requesting process's memory and in a store outside the workspace
 * (never in .rigour/ or the event log, which agents write). Studio consumes it once and signs the
 * decision with it; the requester accepts only a decision whose signature verifies, so appending
 * a decision line to .rigour/events.jsonl approves nothing.
 */

import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import fs from 'node:fs';
import path from 'path';
import { withFileLock, writeJsonAtomic } from '../utils/file-lock.js';
import { repoStateDir } from '../utils/user-state.js';
import { assertOwnRepository } from '../utils/profile.js';

export type ArbitrationDecision = 'approve' | 'reject';

interface TokenEntry {
    token: string;
    expiresAt: number;
    command?: string;
}

type TokenStore = Record<string, TokenEntry>;

function storePath(cwd: string): string {
    return path.join(repoStateDir(cwd), 'arbitration-tokens.json');
}

function readStore(file: string): TokenStore {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof SyntaxError) return {};
        throw error;
    }
}

export async function issueArbitrationToken(
    cwd: string, requestId: string, ttlMs = 60_000, command?: string,
): Promise<string> {
    if (!assertOwnRepository(cwd)) throw new Error('This profile cannot issue an approval for this checkout.');
    const token = randomBytes(24).toString('hex');
    const file = storePath(cwd);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    withFileLock(file, 'arbitration token store', () => {
        const store = readStore(file);
        const now = Date.now();
        for (const [key, entry] of Object.entries(store)) {
            if (entry.expiresAt <= now) delete store[key];
        }
        store[requestId] = { token, expiresAt: now + ttlMs, command };
        writeJsonAtomic(file, store, 0o600);
    });
    return token;
}

function decisionProof(token: string, requestId: string, decision: ArbitrationDecision): string {
    return createHmac('sha256', token).update(`${requestId}:${decision}`).digest('hex');
}

/**
 * Studio side: consume the request's token once and sign the human's decision with it.
 * Null when the request is unknown, expired or already decided.
 */
export async function signArbitrationDecision(
    cwd: string, requestId: string, decision: ArbitrationDecision, command?: string,
): Promise<string | null> {
    if (!requestId || !assertOwnRepository(cwd)) return null;
    const file = storePath(cwd);
    if (!fs.existsSync(file)) return null;
    return withFileLock(file, 'arbitration token store', () => {
        const store = readStore(file);
        if (!Object.hasOwn(store, requestId)) return null;
        const entry = store[requestId];
        if (entry.command !== undefined && entry.command !== command) return null;
        delete store[requestId];
        writeJsonAtomic(file, store, 0o600);
        return Date.now() >= entry.expiresAt ? null : decisionProof(entry.token, requestId, decision);
    });
}

/** Requester side: true only for a decision signed with the token this process issued. */
export function verifyArbitrationDecision(token: string, requestId: string, decision: unknown, proof: unknown): boolean {
    if ((decision !== 'approve' && decision !== 'reject') || typeof proof !== 'string') return false;
    const expected = Buffer.from(decisionProof(token, requestId, decision));
    const given = Buffer.from(proof);
    return expected.length === given.length && timingSafeEqual(expected, given);
}
