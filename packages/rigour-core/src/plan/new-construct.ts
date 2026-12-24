/**
 * The constructs a change can add that act without a condition of their own (new-behaviour.ts): a lock, state that
 * outlives a call, a cache, a retry, a timer, work in the background, a package the repository did not have. They are
 * asked about only where the plan says nothing of them: a plan that asks for a lock has the person's yes for one.
 */
import type { PlanContent } from './parse-plan.js';
import type { Signal, SignalKind } from './new-behaviour.js';

export type ConstructKind = 'lock' | 'shared state' | 'cache' | 'retry' | 'timer' | 'background work' | 'new dependency';

/** A field or variable that says it is a cache: `_cache`, `rateCache`, `memo`. */
export const CACHE_NAME = /(?:^|[_#])(?:cached?|memo)(?:$|_|s$)|[a-z](?:Cache|Memo)s?$|^#?(?:cache|memo)[A-Z]/;
/** What a loop that tries again calls its count. */
export const ATTEMPT = /(?:^|[^A-Za-z])(?:max_?)?(?:attempts?|retry|retries|tries)(?![a-z])|[a-z](?:Attempts?|Retry|Retries|Tries)(?![a-z])/i;

/** What two things at once are called: a lock is what a plan that says so means, also in "no concurrent runs". */
const AT_ONCE = String.raw`\bconcurren\w*|\bthread[- ]?saf\w*|\brace conditions?\b|\braces\b|\bat (?:the same time|once)\b|\bsimultaneous\w*`;
const CACHES = String.raw`\bcach\w*|\bmemoi[sz]\w*|\bin[- ]memory\b|\bremember\w*`;
const RETRIES = String.raw`\bre-?tr(?:y|ies|ied|ying)\b|\battempts?\b|\bback-?off\b|\btr(?:y|ies) (?:it )?again\b`;

/** The words a plan names each construct with. */
const WORDS: Record<ConstructKind, string> = {
    lock: String.raw`\b(?:un)?lock(?:s|ed|ing|file)?\b|\bmutex\w*|\bsemaphores?\b|${AT_ONCE}`,
    'shared state': String.raw`\bstate\b|\bkeep(?:s|ing)? track\b|\bsingletons?\b|\bregist(?:ry|er)\w*|\bglobals?\b|\bmodule[- ]level\b|${CACHES}`,
    cache: CACHES,
    retry: RETRIES,
    timer: String.raw`\btimers?\b|\btimeouts?\b|\bdelay\w*|\bwait\w*|\bsleep\w*|\bpaus\w*|\bschedul\w*|\bintervals?\b|\bpoll\w*|\bdebounc\w*|\bthrottl\w*|\bperiodic\w*|\bevery (?:\d|few|second|minute|hour)|\b\d+ ?(?:ms|s|sec\w*|min\w*)\b|${RETRIES}`,
    'background work': String.raw`\bbackground\b|\bthread\w*|\bworkers?\b|\bparallel\w*|\basync\w*|\bprocess pool\b|${AT_ONCE}`,
    'new dependency': '(?!)',
};
/** Said right before a word, it is what the plan does not want: "no cache", "without adding a lock". */
const NOT_WANTED = /\b(?:no|not an?|without|avoid(?:s|ing)?|instead of|(?:do not|don['’]t|never|not) (?:add|use|introduce|need|make|create|put in|bring in))\s+(?:(?:adding|using|introducing|any|an?|the|new|extra|more|other|need for)\s+)*(?:[\w-]+\s+)?$/i;

const isConstruct = (kind: SignalKind): kind is ConstructKind => kind in WORDS;
const plain = (line: string): string => line.replace(/\*\*|__/g, '').replace(/\s+/g, ' ').trim();
const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whether the plan's own words ask for a construct, or name it; what it leaves out or does not want is no such word. */
export function plannedConstruct(plan: Pick<PlanContent, 'text' | 'notIncluded'>, signal: Signal): boolean {
    if (!isConstruct(signal.kind)) return false;
    const names = (signal.names ?? []).filter(name => name.length > 2).map(name => String.raw`(?<![\w-])${escaped(name)}(?![\w-])`);
    const word = new RegExp([WORDS[signal.kind], ...names].join('|'), 'gi');
    const always = new RegExp(`^(?:${AT_ONCE})`, 'i');
    return plan.text.split('\n').map(plain).filter(line => !plan.notIncluded.some(out => out.text && line.includes(out.text)))
        .some(line => [...line.matchAll(word)].some(at => always.test(at[0]) || !NOT_WANTED.test(line.slice(0, at.index))));
}
