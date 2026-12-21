import fs from 'fs-extra';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { localStatePath, verifyArbitrationDecision } from '@rigour-labs/core';

/**
 * Fail-closed: timeout with no human decision → timeout-deny (not approve).
 * Only a decision Studio signed with this request's token counts; any other line is ignored.
 */
export async function pollArbitration(
    cwd: string, rid: string, token: string, timeout: number, signal?: AbortSignal,
): Promise<string> {
    const eventsPath = localStatePath(cwd, 'events.jsonl');
    const deadline = Date.now() + timeout;
    for (;;) {
        signal?.throwIfAborted();
        const found = await readArbitrationDecision(eventsPath, rid, token);
        signal?.throwIfAborted();
        if (found) return found;
        const remaining = deadline - Date.now();
        if (remaining <= 0) return 'timeout-deny';
        await delay(Math.min(1_000, remaining), undefined, { signal });
    }
}

async function readArbitrationDecision(eventsPath: string, rid: string, token: string): Promise<string | null> {
    if (!(await fs.pathExists(eventsPath))) return null;
    const content = await fs.readFile(eventsPath, 'utf-8');
    const lines = content.split('\n').filter(l => l.trim());
    for (const line of lines.reverse()) {
        let event: any;
        try {
            event = JSON.parse(line);
        } catch {
            continue;
        }
        if (event.tool === 'human_arbitration' && event.requestId === rid
            && verifyArbitrationDecision(token, rid, event.decision, event.proof)) {
            return event.decision;
        }
    }
    return null;
}
