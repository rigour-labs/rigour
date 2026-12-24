/** `rigour hooks check`: what an agent just wrote, checked, and told in the format the agent that called it reads. */
import { allowLastDLPBlock, recordSessionBaseline } from '@rigour-labs/core';
import type { HookCheckerResult } from '@rigour-labs/core';
import { hookProfileConflict } from '@rigour-labs/core/profile';
import { readAgentEvent, type AgentEvent } from '../agents/event.js';
import { atMoment } from '../agents/moments.js';
import { PARTS } from '../agents/parts.js';
import { replyTo, type Say } from '../agents/say.js';
import { hookStdin } from './hook-input.js';
import { checkWritten, findingLine, reportOnlyEditNote, shellWritesOf } from './hooks-check-run.js';
import { isCursorHookPayload, parseStdinFiles } from './hooks-payload.js';
import { secretCheck } from './hooks-secrets.js';
import type { HooksCheckOptions } from './hooks-types.js';

interface Given { cwd: string; files: string[]; session?: string; cursor: boolean; event?: string; raw: string; /** A shell call's: the files are what it wrote. */ input?: Record<string, unknown>; payload?: { cwd?: unknown; tool_use_id?: unknown; session_id?: unknown } }

/** What a hook's payload names: the files written, by an edit or by a shell call, and the session they were written in. */
function givenOnStdin(raw: string, cwd: string): Given {
    let payload: any;
    try {
        payload = JSON.parse(raw);
    } catch (error) {
        // Not valid JSON: said on stderr only, stdout must stay clean. Its lines are read as file names.
        process.stderr.write(`[rigour-hook-debug] stdin JSON parse failed: ${error instanceof Error ? error.message.slice(0, 100) : ''}\n`);
        return { cwd, files: parseStdinFiles(raw), cursor: false, raw };
    }
    if (typeof payload?.cwd === 'string' && payload.cwd) cwd = payload.cwd; // the agent's directory, as bin.ts chose the profile by
    const session = payload?.session_id || payload?.conversation_id;
    const known = typeof session === 'string' ? { session } : {};
    // The session's first edit fixes the commit its stop review starts from (hooks-stop.ts); never into another profile's home.
    if (known.session && !hookProfileConflict(cwd)) recordSessionBaseline(cwd, known.session);
    const shell = payload?.tool_name === 'Bash';
    return {
        cwd, raw, ...known, event: payload?.hook_event_name, files: shell ? [] : parseStdinFiles(raw), ...(shell ? { payload, input: payload.tool_input } : {}),
        cursor: isCursorHookPayload(payload) || typeof payload?.new_content === 'string',
    };
}

interface Said { event: AgentEvent; say: Say }

/** What else Rigour says at this moment; before the check, which takes the record of what a shell call wrote. */
async function saidAt(given: Given): Promise<Said | undefined> {
    const event = /^PostToolUse(Failure)?$/.test(given.event ?? '') ? readAgentEvent(given.raw, given.cwd) : undefined;
    return event && { event, say: await atMoment(event, PARTS) };
}

/** Nothing was checked: never report a pass, or a hook wired to the wrong input looks healthy. */
function nothingChecked(options: HooksCheckOptions, cursor: boolean): void {
    // The old edit hook passes "$TOOL_INPUT_file_path", which the agent never sets: an empty --files. Say so on every
    // edit, with a non-zero exit the agent shows the person, until it is migrated; it never blocks the edit.
    if (!options.stdin && options.files !== undefined) {
        process.stderr.write('[rigour] This edit hook is the old form: it passes a variable the agent never sets, so no edit is checked. Run: rigour setup\n');
        process.exitCode = 1;
    } else if (!cursor) process.stderr.write('[rigour] hooks check: no file in the hook input, nothing checked\n');
    process.stdout.write(JSON.stringify(cursor ? { continue: true } : { status: 'skipped', reason: 'no files', failures: [], duration_ms: 0 }));
}

export async function hooksCheckCommand(cwd: string, options: HooksCheckOptions = {}): Promise<void> {
    // Learn from the last secret the scan was wrong about.
    if (options.dlpAllowLast) {
        const count = await allowLastDLPBlock(cwd, 'hook');
        process.stdout.write(JSON.stringify({ learned: count, message: `Recorded ${count} detection(s) as false positives` }));
        return;
    }
    if (options.mode === 'dlp') return secretCheck(cwd, options);

    const given = options.stdin
        ? givenOnStdin(await hookStdin(), cwd)
        : { cwd, raw: '', cursor: false, files: (options.files ?? '').split(',').map(f => f.trim()).filter(Boolean) } as Given;
    const said = await saidAt(given);
    if (given.payload) {
        given.files = shellWritesOf(given.payload, given.cwd, given.input);
        if (!given.files.length) return void process.stdout.write(said ? replyTo(said.event, said.say) : ''); // nothing to check
    }
    if (given.files.length === 0) return nothingChecked(options, given.cursor);

    const agentId = options.agent || process.env.RIGOUR_AGENT_ID;
    const { result, blocking, beside } = await checkWritten(given.cwd, given.files, {
        block: options.block, session: given.session, ...(options.timeout ? { timeout: Number(options.timeout) } : {}),
        ...(agentId ? { agentId } : {}), ...(given.cursor ? { agent: 'cursor' } : {}),
    });
    process.stdout.write(JSON.stringify(given.cursor ? cursorAnswer(result, blocking) : answer(said, result, blocking, beside)));
    sayOnStderr(result);
    if (blocking) process.exitCode = 2;
    else if (options.block && result.status === 'fail') process.stderr.write(`${reportOnlyEditNote(result.failures)}\n`);
}

function cursorAnswer(result: HookCheckerResult, blocking: boolean): object {
    if (result.status !== 'fail') return { continue: true };
    // With --block Cursor is told to stop, otherwise only warned.
    return { continue: !blocking, user_message: `⚠️ Rigour: ${result.failures.length} issue(s) found:\n${result.failures.map(findingLine).join('\n')}` };
}

/** The check's result, with what else Rigour says at this moment as the agent reads it. */
function answer(said: Said | undefined, result: HookCheckerResult, blocking: boolean, beside: string[]): object {
    if (!said) return result;
    const { event, say } = said;
    // A hook that ends with exit 2 has its stdout read by no one: what the parts say goes with the findings.
    if (blocking) for (const line of [say.deny, ...(say.context ?? [])]) if (line) process.stderr.write(`${line}\n`);
    const told = replyTo(event, { ...say, context: [...beside, ...(say.context ?? [])] });
    return told ? { ...result, ...JSON.parse(told) } : result;
}

function sayOnStderr(result: HookCheckerResult): void {
    // What the file already had before this change: said, never blocking.
    for (const note of result.notes ?? []) process.stderr.write(`[rigour/${note.gate}] note: ${note.file}${note.line ? `:${note.line}` : ''}: ${note.message}\n`);
    for (const line of result.info ?? []) process.stderr.write(`[rigour] info: ${line}\n`);
    if (result.status === 'fail') for (const failure of result.failures) process.stderr.write(`[rigour/${failure.gate}] ${failure.file}${failure.line ? `:${failure.line}` : ''}: ${failure.message}\n`);
}
