/** What the hooks record for Studio: one line per event, in this checkout's local state. */
import fs from 'fs-extra';
import path from 'path';
import { randomUUID } from 'crypto';
import { localStatePath } from '@rigour-labs/core';
import { assertOwnRepository } from '@rigour-labs/core/profile';

const MAX_EVENT_LOG_LINES = 2000;

export async function logStudioEvent(cwd: string, event: Record<string, unknown>): Promise<void> {
    if (!assertOwnRepository(cwd)) return;
    try {
        const eventsPath = localStatePath(cwd, 'events.jsonl');
        await fs.ensureDir(path.dirname(eventsPath));
        const logEntry = JSON.stringify({
            id: randomUUID(),
            timestamp: new Date().toISOString(),
            ...event,
        }) + '\n';
        await fs.appendFile(eventsPath, logEntry);

        // Rotate: keep last MAX_EVENT_LOG_LINES entries to prevent unbounded growth
        await rotateEventLog(eventsPath);
    } catch {
        // Silent fail
    }
}

async function rotateEventLog(eventsPath: string): Promise<void> {
    try {
        const stat = await fs.stat(eventsPath);
        // Only check rotation when file exceeds ~500KB (avoids reading on every append)
        if (stat.size < 512 * 1024) return;

        const content = await fs.readFile(eventsPath, 'utf-8');
        const lines = content.trim().split('\n');
        if (lines.length > MAX_EVENT_LOG_LINES) {
            const trimmed = lines.slice(-MAX_EVENT_LOG_LINES).join('\n') + '\n';
            await fs.writeFile(eventsPath, trimmed);
        }
    } catch {
        // Silent fail — rotation is best-effort
    }
}
