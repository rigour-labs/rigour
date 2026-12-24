/**
 * Whether a yes in Claude Code came from its own prompt. A hook's payload is plain JSON, which an agent's shell can write
 * too; the call it speaks of is in the session's transcript, by its id, under the tool that asks a person. It has no
 * result there yet: Claude Code adds that after this hook. The transcript is written a moment later than it happens, so
 * a call that is not there is looked for again; one that never shows leaves the question open, to be answered by code.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { AgentEvent } from './event.js';

const WAIT_MS = 1500;
const AGAIN_MS = 100;
/** The call is near the end: a person's answer is what the session waited for. */
const TAIL_BYTES = 8 * 1024 * 1024;
/** What a call is about, which has to be the same in both. */
const ABOUT = ['file_path', 'notebook_path', 'plan'];

const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' ? value as Record<string, unknown> : {});
const real = (file: string): string => { try { return fs.realpathSync.native(file); } catch { return path.resolve(file); } };

/** Claude Code keeps every transcript in its own folder; a file elsewhere is not one. */
function isTranscript(file: string): boolean {
    const projects = real(path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects'));
    return real(file).startsWith(projects + path.sep);
}

function tail(file: string): string {
    let fd: number | undefined;
    try {
        fd = fs.openSync(file, 'r');
        const { size } = fs.fstatSync(fd);
        const bytes = Buffer.alloc(Math.min(size, TAIL_BYTES));
        return bytes.subarray(0, fs.readSync(fd, bytes, 0, bytes.length, size - bytes.length)).toString('utf8');
    } catch {
        return '';
    } finally {
        if (fd !== undefined) fs.closeSync(fd);
    }
}

const asked = (input: Record<string, unknown>): string => JSON.stringify(Array.isArray(input.questions) ? input.questions.map(q => record(q).question) : []);

/** `yes` it is there and still open, `no` it is another call or has its result already, `not yet` it is not there. */
function look(event: AgentEvent): 'yes' | 'no' | 'not yet' {
    let found: 'yes' | 'not yet' = 'not yet';
    for (const line of tail(event.transcript!).split('\n')) {
        if (!line.includes(event.call!)) continue;
        let content: unknown;
        try { content = record(record(JSON.parse(line)).message).content; } catch { continue; }
        for (const part of (Array.isArray(content) ? content : []).map(record)) {
            if (part.type === 'tool_result' && part.tool_use_id === event.call) return 'no';
            if (part.type !== 'tool_use' || part.id !== event.call) continue;
            const input = record(part.input);
            const same = part.name === event.toolName && asked(input) === asked(event.input) && ABOUT.every(key => typeof input[key] !== 'string' || input[key] === event.input[key]);
            if (!same) return 'no';
            found = 'yes';
        }
    }
    return found;
}

export async function seenInSession(event: AgentEvent): Promise<boolean> {
    if (!event.transcript || !event.call || !isTranscript(event.transcript)) return false;
    for (const until = Date.now() + WAIT_MS; ;) {
        const seen = look(event);
        if (seen !== 'not yet' || Date.now() >= until) return seen === 'yes';
        await new Promise(resolve => { setTimeout(resolve, AGAIN_MS); });
    }
}
