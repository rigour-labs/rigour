/**
 * What a briefing told the agent, by kind, for Studio's lines ("Briefed before writing: 2 rules, 1 lesson and 1 from
 * git history"): the repository's rules, the team's lessons (and points settled against), its git history (past fixes,
 * files that change together), its build and test commands, the notes agents saved and the code that exists already. A
 * command, a past fix or an agent's note is never called a rule or a lesson.
 */
export interface BriefKinds {
    rules: number;
    lessons: number;
    /** Notes a person approved for the team. */
    approved?: number;
    /** Ways the team works that a person confirmed. */
    habits?: number;
    history: number;
    commands: number;
    /** Saved by an agent, not confirmed by a person. Absent in records from before briefings held them, as is `code`. */
    notes?: number;
    code?: number;
    /** Candidates to look at: code that may do it already. */
    likely?: number;
}

/** The kind of each briefing item, counted. */
export function briefKinds(items: Array<{ kind: string }>): BriefKinds {
    const kinds: BriefKinds = { rules: 0, lessons: 0, history: 0, commands: 0 };
    for (const { kind } of items) {
        if (kind === 'lesson' || kind === 'settled') kinds.lessons++;
        else if (kind === 'fix' || kind === 'co-change') kinds.history++;
        else if (kind === 'commands') kinds.commands++;
        else if (kind === 'note') kinds.notes = (kinds.notes ?? 0) + 1;
        else if (kind === 'habit') kinds.habits = (kinds.habits ?? 0) + 1;
        else if (kind === 'approved') kinds.approved = (kinds.approved ?? 0) + 1;
        else if (kind === 'code') kinds.code = (kinds.code ?? 0) + 1;
        else if (kind === 'likely') kinds.likely = (kinds.likely ?? 0) + 1;
        else kinds.rules++;
    }
    return kinds;
}

const count = (n: number, noun: string, plural = `${noun}s`) => `${n} ${n === 1 ? noun : plural}`;

/** "a, b and c". */
function listed(parts: string[]): string {
    return parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/**
 * What a briefing of `items` told the agent, in words. With `kinds` (recorded since briefings counted them), each kind
 * by name; an older record has only `rules`, the items that were not lessons, said as "from the repository" since it
 * may hold commands and history too.
 */
export function briefToldText(items: number, rules: number, kinds: Partial<BriefKinds> | undefined): string {
    if (kinds && Object.values(kinds).some(n => typeof n === 'number' && n > 0)) {
        const parts = [
            kinds.rules ? count(kinds.rules, 'rule') : '',
            kinds.lessons ? count(kinds.lessons, 'lesson') : '',
            kinds.habits ? count(kinds.habits, 'habit') : '',
            kinds.history ? `${kinds.history} from git history` : '',
            kinds.approved ? count(kinds.approved, 'approved note') : '',
            kinds.notes ? count(kinds.notes, 'saved note') : '',
            kinds.code ? 'code that already exists' : '',
            kinds.likely ? 'code that may already exist' : '',
            kinds.commands ? 'the build and test commands' : '',
        ].filter(Boolean);
        return listed(parts);
    }
    if (rules > 0 && rules <= items) return listed([`${rules} from the repository`, items - rules ? count(items - rules, 'lesson') : ''].filter(Boolean));
    return count(items, 'item');
}
