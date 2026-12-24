/**
 * A habit: something a team does the same way almost every time and never wrote down. Rigour finds it (in the code, or
 * in what people keep asking for), asks a person once whether it is how the team wants it, and from then on tells every
 * agent. Until a person says yes it is only a question.
 */

/** Where a habit shows in the code: how many files follow it, of those that show it either way. */
export interface CodeEvidence {
    follows: number;
    of: number;
    /** Up to three files that follow it. */
    examples: string[];
    /** Up to two that do it another way. */
    exceptions: string[];
}

/** One time a person asked for it, as its review comment or correction is stored. */
export interface AskedOnce {
    text: string;
    author: string;
    /** The pull request, for a review comment. */
    pr?: number;
    /** The stored id of the review comment or the correction. */
    comment?: string;
    file?: string;
}

/** Who asked for it, and where: oldest first. */
export interface AskEvidence {
    /** How many separate pull requests or sessions it came up in. */
    times: number;
    /** By how many people. */
    people: number;
    asks: AskedOnce[];
}

interface HabitBase {
    /** The same habit has the same key next month, whatever its counts are by then. */
    key: string;
    /** What the habit is about, whatever the answer is there: of two about one thing, the narrower scope wins for a file. */
    about: string;
    /** What to do, in one plain sentence an agent can follow. */
    text: string;
    /** A glob of the files it is for. */
    scope: string;
    /** The one line a person answers. */
    question: string;
}

export type Habit = HabitBase & (
    | { source: 'code'; evidence: CodeEvidence }
    | { source: 'reviews' | 'corrections'; evidence: AskEvidence }
);

/** What one file shows of one trait: the ways it follows, and the ways it can say nothing about (a one-word name fits several casings). */
export interface Sighting {
    file: string;
    ways: string[];
    unclear?: string[];
    /** It takes another of the project's own ways, not the one the habit is instead of: the team is that much less of one mind, but it is no exception to name or count. */
    otherOwn?: boolean;
}

/** How a way of doing something is worded: what new code should do, and what the files do. */
export interface Wording {
    /** "Name new component files in PascalCase, like `UserCard.tsx`." */
    text: string;
    /** Follows "218 of 224 files in `src/api`": "throw `ApiError`, not a plain `Error`". */
    does: string;
    /** What was counted, "files" when absent, and which of them: "files" in `src/api` "that throw". */
    counted?: string;
    which?: string;
}

/** One thing a team may do in one way: every file that shows it, and the words for each way worth telling an agent. */
export interface Trait {
    about: string;
    /** The file names it is for, as the last part of a glob (`*.{ts,tsx}`). */
    files: string;
    sightings: Sighting[];
    /**
     * Where it can be a habit: in the whole repository alone, when its `files` already say where (`services/*`), or there
     * and in packages, when a mere folder would settle it (every test under `src/` is beside the code it is under).
     */
    within?: 'repository' | 'packages';
    /** The words for a way; undefined when it is not worth asking about (what any agent does anyway). */
    say: (way: string, examples: string[]) => Wording | undefined;
    /** A written rule that speaks of this: the team already said it, or says otherwise. */
    written: RegExp;
    /** A way that takes in the others, asked about only where none of them passes alone ("one of the project's error classes"). */
    broad?: string;
    /** The lint rules, formatter settings or compiler options that decide it already. */
    linted?: string[];
}
