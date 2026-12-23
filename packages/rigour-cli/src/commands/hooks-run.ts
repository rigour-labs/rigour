/**
 * `rigour hooks run --tool <agent>`: everything Rigour does at one moment of an agent's work, in one process, whatever
 * the moment is. Its command line never changes with what Rigour adds, which matters in Codex: a hook whose text changed
 * is skipped there until the person trusts it again.
 *
 *   - before a file is written or a command runs: the secret check, then the team's word on the file;
 *   - after: the edit check, on every file a patch or a shell command wrote;
 *   - at a prompt, a start, a subagent: the briefing; at the finish: the stop review.
 */
import fs from 'fs';
import { recordSessionBaseline, recordHookPayload } from '@rigour-labs/core';
import { hookProfileConflict } from '@rigour-labs/core/profile';
import { readAgentEvent, type AgentEvent, type AgentTool } from '../agents/event.js';
import { atMoment, joinSays, type Part, type Parts } from '../agents/moments.js';
import { partsFor } from '../agents/parts.js';
import { replyTo } from '../agents/say.js';
import { checkWritten, findingLine, reportOnlyEditNote, shellWritesOf } from './hooks-check-run.js';
import { isCommit, repositoryOf, takeCorrections } from './hooks-push.js';
import { secrets } from './hooks-secrets.js';
import { hooksStopCommand } from './hooks-stop.js';
import { recordToolStart, toolCallId } from './shell-writes.js';

export interface HooksRunOptions {
    tool?: string;
    /** What the edit check finds is the agent's to fix before it goes on. */
    block?: boolean;
    /** False: installed without briefings. */
    brief?: boolean;
    /** False: installed without the secret check. */
    dlp?: boolean;
}

const callOf = (event: AgentEvent) => ({ cwd: event.cwd, tool_use_id: event.call, session_id: event.session });

/** When a shell call started, so the check after it finds the files it wrote; before a commit, what a person changed so far. */
const shellStarts: Part = event => {
    const repo = repositoryOf(event.cwd);
    const call = toolCallId(callOf(event));
    if (repo && call) recordToolStart(repo, call);
    if (repo && isCommit(event.command ?? '')) takeCorrections(repo);
    return undefined;
};

const activity: Part = event => recordHookPayload({ tool_name: event.toolName, tool_input: event.input, cwd: event.cwd }, event.cwd) as undefined;

const editCheck = (block: boolean): Part => async event => {
    if (event.session && !hookProfileConflict(event.cwd)) recordSessionBaseline(event.cwd, event.session);
    const files = event.moment === 'ran' ? shellWritesOf(callOf(event), event.cwd, event.command ?? '') : event.files.filter(file => fs.existsSync(file)); // a deleted file has nothing to check
    if (!files.length) return undefined;
    const agentId = process.env.RIGOUR_AGENT_ID;
    const { result, blocking, beside: context } = await checkWritten(event.cwd, files, { block, session: event.session, agent: event.tool, ...(agentId ? { agentId } : {}) });
    if (result.status !== 'fail') return { context };
    const found = `Rigour found ${result.failures.length === 1 ? 'a problem' : `${result.failures.length} problems`} in what you just wrote:\n${result.failures.map(findingLine).join('\n')}`;
    return blocking ? { deny: `${found}\nFix it before you go on.`, context } : { context: [block ? `${found}\n${reportOnlyEditNote(result.failures)}` : found, ...context] };
};

/** Rigour's own checks at each moment, before what the features add (agents/parts.ts). */
function checks(options: HooksRunOptions, tool: AgentTool): Parts {
    const secret = options.dlp === false ? [] : [secrets];
    const edited = [editCheck(!!options.block)];
    return {
        edit: [activity, ...secret],
        command: [shellStarts, activity, ...secret],
        // Only Cursor's hooks have read prompts for secrets: what a person types to the others is theirs to send.
        prompt: tool === 'cursor' ? secret : [],
        edited, ran: edited,
    };
}

/** The hook's answer; empty when there is nothing to say. */
export async function hooksRunCommand(stdin: string, fallbackCwd: string, options: HooksRunOptions): Promise<string> {
    const event = readAgentEvent(stdin, fallbackCwd, options.tool as AgentTool);
    if (!event) return '';
    if (event.moment === 'stop') return hooksStopCommand(event.tool, stdin, fallbackCwd);
    const parts = partsFor(options.brief !== false);
    if (event.moment === 'ran') { // the check takes the record of what the command wrote: whoever else reads it goes first
        const said = await atMoment(event, parts);
        return replyTo(event, joinSays([await atMoment(event, checks(options, event.tool)), said]));
    }
    const checked = await atMoment(event, checks(options, event.tool));
    // A call that is refused does not happen: nothing about it is worth saying, and what is said once is kept for the next.
    const refused = checked.deny && (event.moment === 'edit' || event.moment === 'command');
    return replyTo(event, refused ? checked : joinSays([checked, await atMoment(event, parts)]));
}
