/**
 * The briefing: before an agent writes, what a senior on this team would tell it about the task. The repository's own
 * rules and the team's verified lessons for the files the task will likely touch, and the points the team settled
 * against (so the agent does not re-raise or re-do them), at most `limit` items, each cited to where it came from.
 *
 * Nothing here is new knowledge: the same rules and lessons the reviewer checks a change against, selected by the same
 * matchers, before the code exists instead of after. On a repository with no Rigour record yet, what the repository
 * itself holds (cold-start.ts): how it builds and tests, its contributor and agent rules summarized, and what git
 * history says about the task's files. Then what Rigour already keeps and an agent would otherwise have to ask for: the
 * notes earlier agents saved (saved-notes.ts) and the code that exists already (existing-code.ts). It is deterministic
 * (no model call), local, and it never blocks.
 */
import { spawnSync } from 'child_process';
import { readBans } from '../rules/rule-words.js';
import { rulesForDiff, type RepoRule } from '../review-learning/repo-rules.js';
import { reachesFile } from '../review-learning/lesson-reach.js';
import { lastDecision, type ReviewLesson } from '../review-learning/lessons.js';
import { describeLesson, lessonOrder, lessonsForDiff, lessonView, rejectedForDiff, type LessonMode } from '../review-learning/team-lessons.js';
import { appendTaskEvent, taskOf } from '../task/thread.js';
import { recordLessonsServed, recordReuseSuggested } from '../review/learning-events.js';
import { briefKinds } from './brief-kinds.js';
import { commandsItem, guidanceItems, historyItems } from './cold-start.js';
import { existingCodeForEdit, existingCodeForGoal } from './existing-code.js';
import { fileActivity, recentHistory, subjectMatches, type HistoryCommit } from './repo-history.js';
import { habitItems } from './team-habits.js';
import { approvedItems, keptNotes, noteItems, noteTitlesItem } from './saved-notes.js';

/** The most items a briefing gives: past about ten, a briefing is a wall nobody reads. */
export const BRIEFING_MAX_ITEMS = 10;
/** The most items a briefing for one file gives, the first time an agent edits it: a word in passing, not a wall. */
export const FILE_BRIEFING_MAX_ITEMS = 3;
/** A rule longer than this is served by its first sentence and where the whole rule is: one item never floods the briefing. */
const ITEM_MAX_CHARS = 400;
/** All items of a briefing together, at most: once one would pass it, the rest wait for the reviewer. */
const BRIEFING_MAX_CHARS = 3000;
/** The same for the short briefing a subagent gets, with its first line about 1,000 characters. */
const SHORT_BRIEFING_MAX_CHARS = 750;
/** The most files a briefing reads the task's likely reach from. */
const LIKELY_FILES = 20;
/** The most of the task's files whose git history is read: the given ones, or the likeliest of those guessed from the goal. */
const HISTORY_FILES_GIVEN = 5;
const HISTORY_FILES_GUESSED = 1;
/** The most of the repository's own rules, summarized, a briefing adds for any task. */
const GUIDANCE_ITEMS = 4;
/** The most saved notes a task's briefing gives, and one file's: what an agent noted never crowds out what the team decided. */
const TASK_NOTES = 2;
const FILE_NOTES = 1;
/** The most notes the team approved a task's briefing gives, and one file's. */
const TASK_APPROVED = 3;
const FILE_APPROVED = 2;
/** The most of the team's confirmed habits a task's briefing gives; and a file's, beside its three items. */
const TASK_HABITS = 5;
const FILE_HABITS = 3;
/** Branch names that say nothing about a task: their words never pick files. */
const DEFAULT_BRANCHES = new Set(['main', 'master', 'trunk', 'develop', 'development', 'next', 'dev']);

export interface BriefingItem {
    /**
     * rule: the repository's rules files (whole when it names the task's paths, else summarized); lesson and settled: the
     * team's review record; approved: a note a person approved for the team; note: what an agent saved, which no person confirmed;
     * habit: a way this team works that a person confirmed; code: what the codebase already has; likely: what it may have, by its words or its meaning, for the agent to judge;
     * commands: how the repository builds and tests; fix and co-change: the task's files in git history.
     */
    kind: 'rule' | 'lesson' | 'settled' | 'approved' | 'note' | 'habit' | 'code' | 'likely' | 'commands' | 'fix' | 'co-change';
    /** What to do, in the team's words (a rule's text, a lesson's rule), or what the repository's files and history say. */
    text: string;
    /** Where it came from: the rules file (and line), the pull requests a lesson was learned and proven on, the manifests, the git log. */
    cite: string;
    /** A rule that stops the work when it is broken (rules/rule-check.ts). */
    requirement?: boolean;
    id: string;
}

export interface Briefing {
    task?: string;
    goal: string;
    files: string[];
    items: BriefingItem[];
}

export interface BriefingInput {
    /** What the task is for: the agent's first prompt, a ticket's summary, the pull request's title. The branch name when absent. */
    goal?: string;
    /** The files the task will touch, when known; otherwise the branch's own changes and the files the goal names. */
    files?: string[];
    /** The goal's vector from the on-device model (goalMeaning), where the index was embedded by it. */
    meaning?: number[];
    lessons?: LessonMode;
    limit?: number;
    /** Ids of items the agent was given already: left out, and what comes after them takes their place. */
    given?: ReadonlySet<string>;
    /** Only the rules that stop the work, for an agent another one started: it has a part of the task and little room. */
    short?: boolean;
}

/**
 * The briefing for a task in this checkout: requirement rules first (a break of one blocks later), then the team's
 * verified lessons, the points the team settled against, the notes it approved and the habits it confirmed; then the code that exists already for it and the notes
 * agents saved about it; then what the repository itself says (how it builds and tests), the code that may exist already
 * under other words, past fixes on the task's files and the files that change with them; then guidance rules for the task's files, the titles of the other saved notes,
 * then the repository's own rules for any task, summarized; `limit` items at most.
 */
export function buildBriefing(cwd: string, input: BriefingInput = {}): Briefing {
    const task = taskOf(cwd);
    const goal = (input.goal?.trim() || (task ? task.branch.replace(/[/_-]+/g, ' ') : '')).slice(0, 2000);
    // A goal read from the default branch's name ("main") says nothing about the task: it picks no files.
    const pickBy = input.goal?.trim() || (task && !DEFAULT_BRANCHES.has(task.branch) ? goal : '');
    const history = recentHistory(cwd);
    const files = (input.files?.length ? input.files : likelyFiles(cwd, pickBy, history)).slice(0, LIKELY_FILES);
    const limit = Math.max(0, Math.min(input.limit ?? BRIEFING_MAX_ITEMS, BRIEFING_MAX_ITEMS));
    // The rule and lesson matchers read a change: the task's files and the goal's words stand in for the code to come.
    const shape = shapeOf(files, goal);
    // Only rules that name a path or identifier of the task: the reviewer can judge a rule against code; a briefing cannot.
    const read = limit + (input.given?.size ?? 0); // past what was given already, to what was not
    const rules = rulesForDiff(cwd, shape, true, read, true);
    const lessons = lessonsForDiff(cwd, shape, input.lessons ?? 'verified', 5, read, 3).filter(l => l.state === 'verified' || input.lessons === 'all');
    const lessonItems = lessons.map(l => {
        const view = lessonView(l);
        return { kind: 'lesson' as const, ...(lessonOrder(l) ? { requirement: true } : {}), text: describeLesson({ ...view, prs: [], correction: undefined }), cite: lessonCite(l), id: `lesson:${l.id}` };
    });
    if (input.short) {
        const orders = [...rules.filter(r => r.requirement).map(ruleItem), ...lessonItems.filter(i => i.requirement)];
        return { ...(task ? { task: task.key } : {}), goal, files, items: withinBudget(orders.slice(0, limit), SHORT_BRIEFING_MAX_CHARS) };
    }
    const settled = rejectedForDiff(cwd, shape);
    const reached = files.slice(0, input.files?.length ? HISTORY_FILES_GIVEN : HISTORY_FILES_GUESSED);
    const commands = commandsItem(cwd, files);
    // A correction often names the helper that the task itself omits. Keep the original goal for ranking.
    const helpers = [...rules.filter(r => r.requirement), ...lessons.filter(lessonOrder)]
        .flatMap(rule => readBans(rule).requiredCall?.helper ?? []);
    const existing = existingCodeForGoal(cwd, pickBy, { files: input.files ?? [], ...(input.meaning ? { meaning: input.meaning } : {}) }, helpers);
    const [code, likely] = ['code', 'likely'].map(kind => existing.filter(i => i.kind === kind));
    // The files a goal only guesses at are too many to pick notes by: a note must be about the goal, or the given files.
    const kept = keptNotes(cwd, lessons.map(l => lessonView(l).text));
    const about = { goal: pickBy, files: input.files ?? [] };
    const approved = approvedItems(kept, about, TASK_APPROVED);
    const notes = noteItems(kept, about, TASK_NOTES);
    const all: BriefingItem[] = [
        ...rules.filter(r => r.requirement).map(ruleItem),
        ...lessonItems,
        ...settled.map(l => ({ kind: 'settled' as const, text: settledText(l), cite: lessonCite(l), id: `settled:${l.id}` })),
        ...approved,
        ...(input.lessons === 'off' ? [] : habitItems(cwd, files, TASK_HABITS, input.given)),
        ...code,
        ...notes,
        ...(commands ? [commands] : []),
        ...likely,
        ...historyItems(cwd, reached, history),
        ...rules.filter(r => !r.requirement).map(ruleItem),
    ];
    const titles = noteTitlesItem(kept, [...approved, ...notes]);
    const items = [...all, ...(titles ? [titles] : [])].filter(item => !input.given?.has(item.id));
    const room = Math.min(GUIDANCE_ITEMS, limit - items.length);
    items.push(...guidanceItems(cwd, pickBy, files, new Set([...items.map(i => i.id), ...(input.given ?? [])]), room, commands?.text));
    return { ...(task ? { task: task.key } : {}), goal, files, items: withinBudget(items.slice(0, limit)) };
}

/**
 * Where a lesson came from: the pull requests it was learned in, and the teammate who approved or rejected it when a
 * team decision settled it (the display name the team database holds, never a login or an email).
 */
export function lessonCite(l: ReviewLesson): string {
    const { prs, correction } = lessonView(l);
    const decision = lastDecision(l);
    const verb = decision?.kind === 'accepted' ? 'approved' : decision?.kind === 'rejected' ? 'rejected' : undefined;
    const team = decision?.team && verb ? `${verb} by ${decision.team.name} (team)` : '';
    return [prs.length ? `learned in PR ${prs.map(p => `#${p}`).join(', ')}` : '', correction ?? '', team].filter(Boolean).join(', ') || 'the team\'s decision';
}

/** A point the team decided against, or a finding of Rigour's it judged no problem here (nothing to fix). */
export function settledText(l: ReviewLesson): string {
    return `${l.finding ? 'judged not a problem here, do not raise or "fix" it' : 'settled against, do not do or raise it'}: ${lessonView(l).text}`;
}

/**
 * A repository rule as a briefing item, whole when it fits; an over-long one by its first sentence and where the whole
 * rule is (`full rule: AGENTS.md:12`), never cut mid-sentence.
 */
export function ruleItem(r: RepoRule): BriefingItem {
    const where = `${r.source}${r.line ? `:${r.line}` : ''}`;
    const text = r.text.length <= ITEM_MAX_CHARS ? r.text : `${r.text.split(/(?<=[.!?])\s/)[0]} (full rule: ${where})`;
    return { kind: 'rule', text, cite: ruleCite(r.source, r.scope), ...(r.requirement ? { requirement: true } : {}), id: `rule:${r.id}` };
}

/** Items in order while their text and citations fit `max` characters together; the first always. */
export function withinBudget(items: BriefingItem[], max = BRIEFING_MAX_CHARS): BriefingItem[] {
    let used = 0;
    return items.filter((item, i) => {
        used += item.text.length + item.cite.length;
        return i === 0 || used <= max;
    });
}

/** The briefing as an agent reads it: short, numbered, each item with where it came from. Empty when there is nothing to say. */
export function briefingText(briefing: Briefing): string {
    if (briefing.items.length === 0) return '';
    return [`Rigour briefing${briefing.task ? ` for ${briefing.task}` : ''}: how this team builds the code this task will likely touch. Follow these. When you finish, Rigour checks each [must] against your change. Fix each violation before finishing. Only a person can accept an exception.${noteCaution(briefing)}`, ...itemLines(briefing)].join('\n');
}

/** The short briefing as a subagent reads it; empty when no rule that stops the work applies. */
export function shortBriefingText(briefing: Briefing): string {
    return briefing.items.length ? ['Rigour, for your part of this task: break none of these, your change is checked against them.', ...itemLines(briefing)].join('\n') : '';
}

/** Each item on its line, numbered, marked when it is a requirement, a settled point, a note the team approved or an agent's own, and cited. */
export function itemLines(briefing: Pick<Briefing, 'items'>): string[] {
    const mark = (item: BriefingItem) => (item.requirement ? '[must] ' : item.kind === 'settled' ? '[settled] ' : item.kind === 'approved' ? '[approved] ' : item.kind === 'note' ? '[note] ' : '');
    return briefing.items.map((item, i) => `${i + 1}. ${mark(item)}${item.text} (${item.cite})`);
}

/** Said only when there is a note: it is an agent's word, and the lines around it are the team's. */
function noteCaution(briefing: Briefing): string {
    return briefing.items.some(i => i.kind === 'note') ? ' A [note] is what an earlier agent saved, not confirmed by a person: check it against the code.' : '';
}

/**
 * The briefing for one file, the first time an agent edits it: the requirement rules that name it (or its folder), the
 * lessons the team learned on it, then those a person widened to its folder or the whole repository, the points the
 * team settled against on it, a note the team approved about it, then one an agent saved, then what git history says about it (its recent
 * fixes, the files that change with it), then the guidance rules that name it; at most three. `written` is what the
 * agent is about to put in the file: a note that names what it uses is about it too. The same sources as the task's
 * briefing, for this one file. At session start the task's files are often unknown; the first edit of a file is when
 * they are, and when a briefing can be specific.
 */
export function buildFileBriefing(cwd: string, file: string, input: { lessons?: LessonMode; limit?: number; written?: string } = {}): Briefing {
    const task = taskOf(cwd);
    const limit = Math.max(0, Math.min(input.limit ?? FILE_BRIEFING_MAX_ITEMS, FILE_BRIEFING_MAX_ITEMS));
    const shape = shapeOf([file], input.written ?? '');
    const mode = input.lessons ?? 'verified';
    const rules = rulesForDiff(cwd, shape, true, BRIEFING_MAX_ITEMS, true);
    const lessons = lessonsForDiff(cwd, shape, mode, 0, BRIEFING_MAX_ITEMS, BRIEFING_MAX_ITEMS).filter(l => reachesFile(l, file) && (l.state === 'verified' || mode === 'all'));
    const settled = rejectedForDiff(cwd, shape).filter(l => l.file === file);
    const kept = keptNotes(cwd, lessons.map(l => lessonView(l).text));
    const about = { files: [file], ...(input.written ? { written: input.written } : {}) };
    const items: BriefingItem[] = [
        ...rules.filter(r => r.requirement).map(ruleItem),
        // This file's own lessons read as they are; a widened one says where it reaches (a folder, the team).
        ...lessons.map(l => ({ kind: 'lesson' as const, ...(lessonOrder(l) ? { requirement: true } : {}), text: l.file === file && !l.scope ? lessonView(l).text : describeLesson({ ...lessonView(l), prs: [], correction: undefined }), cite: lessonCite(l), id: `lesson:${l.id}` })),
        ...settled.map(l => ({ kind: 'settled' as const, text: settledText(l), cite: lessonCite(l), id: `settled:${l.id}` })),
        ...approvedItems(kept, about, FILE_APPROVED),
        ...noteItems(kept, about, FILE_NOTES),
    ];
    // History and guidance only when the team's own word leaves room: the git log is read only then.
    if (items.length < limit) items.push(...historyItems(cwd, [file], recentHistory(cwd)), ...rules.filter(r => !r.requirement).map(ruleItem));
    return { ...(task ? { task: task.key } : {}), goal: '', files: [file], items: withinBudget(items.slice(0, limit)) };
}

/**
 * On any edit of a file, its first or a later one: the code that exists already when what the agent is about to write
 * declares it again. Recorded as a reuse suggestion too, which Studio shows.
 */
function reinvented(cwd: string, file: string, written: string): BriefingItem[] {
    const found = existingCodeForEdit(cwd, file, written);
    if (!found) return [];
    recordReuseSuggested(cwd, found.planned, found.existing, 'WARN');
    return [found.item];
}

/** A file's briefing as an agent reads it, just before it edits that file. Empty when there is nothing to say. */
export function fileBriefingText(briefing: Briefing): string {
    if (briefing.items.length === 0) return '';
    const history = briefing.items.some(i => i.kind === 'fix' || i.kind === 'co-change') ? ', and what its history shows' : '';
    if (briefing.items.every(i => i.kind === 'code')) return `Rigour, on this edit of ${briefing.files[0]}: ${briefing.items.map(i => `${i.text} (${i.cite})`).join('\n')}`;
    return [`Rigour, before you edit ${briefing.files[0]}: what this team asks of this file${history}.${noteCaution(briefing)}`, ...itemLines(briefing)].join('\n');
}

/**
 * Builds a file's briefing and records it on the task's thread, with the file. `written` is what the agent is about to
 * put in it; with `later` (the file was briefed already this session) only that is looked at. `given`: ids of items the
 * session holds already, so a habit is told with the first file it is for and not with each one after it.
 */
export function briefFile(cwd: string, file: string, input: { lessons?: LessonMode; limit?: number; session?: string; agent?: string; written?: string; later?: boolean; given?: ReadonlySet<string> } = {}): Briefing {
    const built: Briefing = input.later ? { goal: '', files: [file], items: [] } : buildFileBriefing(cwd, file, input);
    const habits = input.later || input.lessons === 'off' ? [] : habitItems(cwd, [file], FILE_HABITS, input.given);
    const standing = { ...built, items: [...built.items, ...habits] };
    const again = input.written ? reinvented(cwd, file, input.written) : [];
    const briefing = { ...standing, items: [...standing.items, ...again] };
    if (input.later && !briefing.items.length) return briefing; // nothing said on a later edit: nothing to record
    servedInStudio(cwd, briefing);
    appendTaskEvent(cwd, { kind: 'brief', file, ...(input.session ? { session: input.session } : {}), ...(input.agent ? { agent: input.agent } : {}), items: briefing.items.length, ids: briefing.items.map(i => i.id), files: [file] });
    return briefing;
}

/** Builds the briefing and records it on the task's thread (what was briefed, by id, so a later review can be read against it). */
export function briefTask(cwd: string, input: BriefingInput & { session?: string; agent?: string }): Briefing {
    // From the repository's top: an agent started in a subfolder names files and rules as the repository does.
    const root = git(cwd, ['rev-parse', '--show-toplevel']) || cwd;
    const briefing = buildBriefing(root, input);
    servedInStudio(root, briefing);
    appendTaskEvent(root, { kind: 'brief', ...(input.session ? { session: input.session } : {}), ...(input.agent ? { agent: input.agent } : {}), items: briefing.items.length, ids: briefing.items.map(i => i.id), files: briefing.files });
    return briefing;
}

/**
 * What a briefing told the agent, in the event log Studio reads ("Told the agent N…"): each item by text and id, and
 * how many of each kind (brief-kinds.ts), so Studio says "2 rules, 1 lesson and 1 from git history", never calling a
 * command or a past fix a rule. `rules` stays the count of items that are not lessons, for readers of older records:
 * Studio counts as lessons only the rest, so the repository's own word is never counted as a lesson the team learned.
 */
export function servedInStudio(cwd: string, briefing: Briefing): void {
    const kinds = briefKinds(briefing.items);
    recordLessonsServed(cwd, 'brief', briefing.items.map(i => i.text), { ids: briefing.items.map(i => i.id), files: briefing.files, rules: briefing.items.length - kinds.lessons, kinds });
}

function ruleCite(source: string, scope?: string): string {
    return scope ? `${source}, for ${scope}` : source;
}

/** A stand-in change for the matchers: each file as touched, the goal's words as the added line. */
function shapeOf(files: string[], goal: string): string {
    const words = goal.replace(/\s+/g, ' ');
    const touched = files.length ? files : ['.'];
    return touched.map(f => `diff --git a/${f} b/${f}\n--- a/${f}\n+++ b/${f}\n@@ -0,0 +1,1 @@\n+${words}\n`).join('');
}

/**
 * The files a task will likely touch: what the branch already changed, then tracked files the goal points at, likeliest
 * first: a path naming a word of the goal ranks by how many it names and how often git history changed it, and a file
 * that commits with the goal's words in their subject kept changing ranks too, so the code a task like this one changed
 * comes before a test fixture that only shares a name.
 */
function likelyFiles(cwd: string, goal: string, history: HistoryCommit[]): string[] {
    const files: string[] = [];
    const main = ['origin/main', 'main', 'origin/master', 'master'].find(ref => git(cwd, ['rev-parse', '--verify', '-q', ref]) !== undefined);
    const base = main ? git(cwd, ['merge-base', 'HEAD', main]) : undefined;
    if (base) files.push(...(git(cwd, ['diff', '--name-only', `${base}...HEAD`]) ?? '').split('\n').filter(Boolean));
    const words = [...new Set(goal.toLowerCase().match(/[a-z][a-z0-9]{2,}/g) ?? [])].filter(w => !STOP.has(w));
    if (words.length && files.length < LIKELY_FILES) {
        const tracked = (git(cwd, ['ls-files']) ?? '').split('\n').filter(Boolean);
        const activity = fileActivity(history);
        const subjects = subjectMatches(history, words);
        const ranked = tracked.map((file, order) => {
            const name = file.toLowerCase();
            const named = words.filter(w => name.includes(w)).length;
            const said = subjects.get(file) ?? 0;
            // Named by the goal: by how much, then by how alive the file is. Not named: only a file such commits kept changing.
            // A test or fixture a little after the code it tests, so the history read is the code's.
            const score = (named ? 3 * named + Math.log2(1 + (activity.get(file) ?? 0)) + said : said >= 4 ? said / 2 : 0) - (TEST_PATH.test(file) ? 0.5 : 0);
            return { file, score, order };
        }).filter(r => r.score > 0 && !files.includes(r.file)).sort((a, b) => b.score - a.score || a.order - b.order);
        for (const { file } of ranked) {
            if (files.length >= LIKELY_FILES) break;
            files.push(file);
        }
    }
    return files;
}

/** A test, spec or fixture path. */
const TEST_PATH = /(^|[/._-])(test|tests|spec|specs|__tests__|fixtures?)([/._-]|$)/i;

// Words that name no part of a codebase. Three-letter words count (`css`, `api`, `ssr`), so the short common ones are here.
const STOP = new Set(['the', 'and', 'for', 'fix', 'add', 'use', 'new', 'get', 'set', 'all', 'not', 'but', 'can', 'via', 'its', 'our', 'out', 'any', 'now', 'bug', 'are', 'was', 'has', 'one', 'two', 'way', 'too', 'also', 'this', 'that', 'with', 'from', 'into', 'when', 'then', 'than', 'have', 'make', 'should', 'would', 'could', 'please', 'there', 'their', 'what', 'which', 'about', 'feat', 'test', 'tests', 'code', 'file', 'files', 'change', 'update', 'handling', 'handle', 'issue', 'issues', 'support', 'adds', 'improve', 'refactor', 'chore']);

function git(cwd: string, args: string[]): string | undefined {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 5000, maxBuffer: 16 * 1024 * 1024 });
    return result.status === 0 ? result.stdout.trim() : undefined;
}
