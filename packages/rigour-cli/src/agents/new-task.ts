/**
 * Whether a prompt starts a new piece of work in a session that is briefed already. Worked out from the words alone, so
 * the same prompt always gets the same answer, and on the side of "no": a missed one still gets each file's own word
 * before it is edited, while a needless briefing in the middle of a task is noise.
 *
 * New work asks for something (a verb of making or changing at the start of a clause) and names at least two things the
 * work so far never named, or says so outright: another ticket, "next task", "the same for …".
 */
import path from 'path';
import { stems } from '@rigour-labs/core';

/** The work a session was last briefed for: what was asked, what was said since, and the files it changed. */
export interface Work { said: string; files: string[] }

/** Words of working on what is in hand: they name no part of a codebase, whoever says them. */
const IN_HAND = stems([
    'test tests testing tested suite run running lint linter type types typecheck format build ci pipeline check checks verify commit commits push pull request merge rebase branch conflict main diff',
    'message changelog entry comment comments docs description summary summarise summarize explain show tell look looks good great thanks perfect okay done ready right wrong left still',
    'error errors fail fails failing failed failure broken broke break red green warning crash log logs logging output result',
    'again back continue proceed stop wait undo revert retry try start finish next first second last step steps part option rest everything anything something nothing thing things task tasks work works working',
    'line lines name names rename variable parameter short small quick quickly simple better clean time today sure mind move across script',
].join(' '));

const ASKS = String.raw`(?:add|build|create|implement|write|update|migrate|refactor|fix|remove|delete|drop|set up|setup|bump|upgrade|translate|switch|speed up|investigate|introduce|convert|replace|port|rewrite|extract|support|integrate|design)`;
const LEAD = String.raw`(?:(?:ok(?:ay)?|great|good|thanks|please|now|then|next|so|and|let'?s|can you|could you|would you|will you|you should|we (?:should|need to|have to)|i (?:want|need|would like|'d like)(?: you)? to|help me)[\s,]+)*`;
const ASKED = new RegExp(`^${LEAD}(?:${ASKS}\\b|i (?:want|need) (?:a|an|the)\\b|we need (?:a|an|the)\\b)`, 'i');
const MOVES_ON = /^(?:(?:ok(?:ay)?|great|good|done|thanks|now)[\s,.]+)*(?:next(?: task| up| one)?\s*[:,]|next task\b|new task\b|another (?:task|thing)\b|(?:now )?(?:let'?s |please )?(?:move on|switch) to\b|(?:please )?(?:start|work) on\b)/i;
const SAME_FOR = /\bsame (?:for|in|to|with|on)\b/i;
/** Goes on with what is in hand, whatever else it names. */
const GOES_ON = /^\s*(?:also|and|but|no|nope|wait|actually|instead|oh|hmm|still|try)\b/i;
/** A turn an agent starts by itself: not a person's words. */
const NOT_SAID = /^\s*<[a-z][\w-]*[\s>]/i;
/** An agent's own command, before what the person says to it: `/plan add paging`. */
const COMMAND = /^\s*\/[\w:-]+(?=\s|$)/;
const LOG_LINE = /^\s*(?:at .+:\d+|File ".+", line \d+|[\w.]*(?:Error|Exception)\b.*:|Traceback\b|\$ |> |\d{4}-\d\d-\d\d[T ])/;
const POINTS_BACK = /\b(?:it|this|that|these|those|them)\b/i;
/** "a script that imports …": this "that" describes the new thing, it points at nothing said before. */
const DESCRIBES = /(\b(?:an?|the)\s+(?:[\w-]+\s+){1,3})that\b/gi;
const TICKET = /\b[A-Z][A-Z0-9]{1,9}-\d{1,7}\b/g;
/** Written like a ticket, and names a standard or a format. */
const STANDARDS = /^(?:UTF|ISO|SHA|MD|RFC|AES|RSA|HTTP|TLS|ES|EC|CVE|GPT|COVID|X)-/;
const FILE_PATH = /(?:[\w@.-]+\/)+[\w.-]+|\b[\w-]+\.[a-z]{1,4}\b/g;

const ticketsIn = (text: string): string[] => (text.match(TICKET) ?? []).filter(ticket => !STANDARDS.test(ticket));

/** The prompt without what was pasted into it: code blocks, quoted lines, and everything from the first line of a log. */
function said(prompt: string): string {
    const lines = prompt.replace(COMMAND, '').replace(/```[\s\S]*?(?:```|$)/g, ' ').split(/\r?\n/).filter(line => !line.trimStart().startsWith('>'));
    const log = lines.findIndex(line => LOG_LINE.test(line));
    return (log < 0 ? lines : lines.slice(0, log)).join('\n').slice(0, 2000).trim();
}

const clauses = (text: string): string[] => text.split(/[.!;:\n]+\s+|[.!;:\n]+$|(?<=\?)\s+|,\s+/).map(clause => clause.trim()).filter(Boolean);

function namedHere(text: string): Set<string> {
    return new Set([...stems(text.replace(TICKET, ' '))].filter(word => !IN_HAND.has(word)));
}

const fresh = (named: Set<string>, known: Set<string>): number => [...named].filter(word => !known.has(word)).length;

/** Paths the prompt names that are neither a file of the work so far nor beside one. */
function otherPaths(text: string, files: string[]): string[] {
    const folders = files.map(file => path.posix.dirname(file.replace(/\\/g, '/')));
    const known = (named: string) => files.some(file => file.replace(/\\/g, '/').endsWith(named)) || folders.some(folder => folder !== '.' && named.includes(`${folder}/`));
    return (text.match(FILE_PATH) ?? []).filter(named => named.includes('/') && !known(named));
}

/** Two things nothing so far named, before any "it" or "that": what follows then points at them, not at the work in hand. */
function namesOwnThing(text: string, asked: string, known: Set<string>): boolean {
    const named = namedHere(text);
    const news = fresh(named, known);
    if (news < 2 || named.size - news > named.size / 4) return false;
    const plain = asked.replace(DESCRIBES, '$1');
    const back = POINTS_BACK.exec(plain);
    return !back || fresh(namedHere(plain.slice(0, back.index)), known) >= 2;
}

/** Whether a prompt says anything a briefing could be chosen by; a bare "yes" or "continue" does not. */
export function namesSomething(prompt: string): boolean {
    return !NOT_SAID.test(prompt) && (namedHere(said(prompt)).size > 0 || ticketsIn(said(prompt)).length > 0);
}

export function startsNewWork(prompt: string, work: Work): boolean {
    const text = said(prompt);
    if (!text || NOT_SAID.test(prompt)) return false;
    const known = new Set([...stems(work.said), ...stems(work.files.join(' '))]);
    if (known.size === 0) return namesSomething(prompt);
    const tickets = ticketsIn(text);
    if (tickets.length) {
        const before = ticketsIn(work.said);
        if (tickets.some(ticket => before.includes(ticket))) return false;
        if (/^(?:\S+\s+){0,2}$/.test(text.slice(0, text.indexOf(tickets[0]))) && !/^(?:commit|mention|reference|link|use)\b/i.test(text)) return true;
    }
    if (GOES_ON.test(text)) return false;
    const news = fresh(namedHere(text), known);
    if (news >= 1 && (MOVES_ON.test(text) || SAME_FOR.test(text))) return true;
    // A question asks about the work; "can you add …?" asks for some.
    const asked = clauses(text).find(clause => ASKED.test(clause));
    if (!asked) return false;
    return otherPaths(text, work.files).length > 0 || namesOwnThing(text, text.slice(text.indexOf(asked)), known);
}

/** Whether a branch's name says the work so far: an agent that cuts the branch for the task in hand has not changed task. */
export function branchSays(branch: string, work: Work): boolean {
    const known = stems(`${work.said} ${work.files.join(' ')}`);
    return ticketsIn(branch.toUpperCase()).some(ticket => ticketsIn(work.said).includes(ticket)) || [...stems(branch)].some(word => known.has(word));
}
