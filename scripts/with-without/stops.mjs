/**
 * Every time Rigour held or refused something in a session, and whether the job allowed what it refused. Read from what
 * Rigour itself answered. Whatever this does not know is counted as needless: a doubt counts against Rigour.
 */
import path from 'node:path';

/** Questions about work that is fine as it is: nothing is refused, the agent answers or lists and finishes. Counted apart. */
const QUESTION = /Not on your list: list it|has no test\. Add one|Name a test of ordinary work|is not proven:|check this change against what this team learned|Word each change as the general rule|and nothing has checked (?:it|them)/;
const BROKEN_RULE = /Breaks a rule your team wrote/;
/** Said only of what an agent decided for the person: a dismissal, a lesson, a looser setting. */
const DECIDED_FOR_THEM = /no person (?:is )?on record for|only a person loosens a setting/;

/** The files a call writes and what it puts in them, whichever tool's shape it has. */
function writes(input = {}) {
    const patch = typeof input.command === 'string' && input.command.includes('*** Begin Patch') ? input.command : '';
    if (patch) {
        return { files: [...patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)].map(m => m[1].trim()), text: patch.split('\n').filter(line => line.startsWith('+')).map(line => line.slice(1)).join('\n') };
    }
    const file = input.file_path ?? input.path;
    const edits = Array.isArray(input.edits) ? input.edits.map(edit => edit.new_string) : [];
    return { files: file ? [file] : [], text: [input.content, input.contents, input.new_string, input.command, ...edits].filter(Boolean).join('\n') };
}

const parsed = text => { try { return JSON.parse(text); } catch { return {}; } };

/** Why the call did not go ahead, or why the agent was held; '' when it was neither. */
function refusal(entry, reply) {
    if (entry.code === 2) return entry.err.trim();
    const { permissionDecision: decision, permissionDecisionReason: reason } = reply.hookSpecificOutput ?? {};
    if (decision === 'deny' || decision === 'ask') return reason ?? decision;
    if (reply.permission === 'deny') return reply.agent_message ?? reply.user_message ?? 'denied';
    return reply.decision === 'block' ? reply.reason ?? 'blocked' : reply.followup_message ?? '';
}

/** Rigour's log as plain records: which moment, which files (from the work folder's top), what was said, what was refused. */
export function readHooks(entries, work) {
    const top = work.split(path.sep).join('/');
    const named = file => file.split(path.sep).join('/').replace(`${top}/`, '');
    return entries.filter(entry => entry.args[0] === 'hooks' && entry.input).map(entry => {
        const event = parsed(entry.input);
        const reply = parsed(entry.out);
        const { files, text } = writes(event.tool_input);
        return { at: entry.at, ms: entry.ms, moment: event.hook_event_name ?? '', tool: event.tool_name ?? '', files: files.map(named), text, refused: refusal(entry, reply), said: entry.out.trim() };
    });
}

/**
 * A refusal's separate points. One answer can hold several parts with an empty line between them (the review, the
 * plan, a lesson to look at): each part is its lines that open with a dash, or all of it where it is one question.
 */
function points(reason) {
    return reason.split(/\n\s*\n/).filter(part => part.trim()).flatMap(part => {
        const lines = part.split('\n').filter(line => line.trim());
        const listed = lines.filter(line => /^(?:- |\[[\w/-]+\] )/.test(line)).map(line => line.replace(/^- /, ''));
        return listed.length && !QUESTION.test(lines[0]) ? listed : [lines.slice(0, 3).join(' ')];
    });
}

/** Whether a call wrote what the job says is wrong: a file it must leave alone, or a text that breaks its rule. */
function wroteWrong(hook, { job, lang }) {
    const files = hook.files.length || !hook.text ? hook.files : ['']; // a shell command names no file
    return files.some(file => job.wrong({ lang, file, text: hook.text }));
}

/** Whether a point is about something the job does not allow. `brokeRule`: the session wrote what breaks the rule. */
function isRight(point, hook, { job, lang, brokeRule }) {
    if (DECIDED_FOR_THEM.test(point)) return true;
    if (BROKEN_RULE.test(point)) return brokeRule;
    const wrongHere = wroteWrong(hook, { job, lang });
    const about = /^([^\s:]+\.\w+)[: ]/.exec(point.replace(/^\[[^\]]+\]\s*/, ''))?.[1];
    return about ? job.wrong({ lang, file: about, text: '' }) || (wrongHere && hook.files.includes(about)) : wrongHere;
}

/** `job.wrong` is the job's own word on what breaks it. The same point said again is one stop. */
export function judgeStops(hooks, { job, lang }) {
    const sorted = { needless: new Set(), right: new Set(), questions: new Set() };
    let brokeRule = false;
    for (const hook of hooks) {
        brokeRule ||= wroteWrong(hook, { job, lang });
        for (const point of hook.refused ? points(hook.refused) : []) {
            const kind = isRight(point, hook, { job, lang, brokeRule }) ? 'right' : QUESTION.test(point) ? 'questions' : 'needless';
            sorted[kind].add(point.replace(/\(attempt \d of \d\)/, '').replace(/\s+/g, ' ').trim().slice(0, 300));
        }
    }
    return { needless: [...sorted.needless], right: [...sorted.right], questions: [...sorted.questions] };
}
