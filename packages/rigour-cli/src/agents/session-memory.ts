/**
 * What an agent's session was told so far: the work it was briefed for, the items it was given and the files whose word
 * it has had. One file per session beside the repository's threads, a line per thing told, only ever appended to: an
 * agent edits several files at once, and each hook is a process of its own. What a person asked for is kept in their
 * words, to brief for it again: a secret among them is taken out first, and only this user can read the file.
 */
import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import { redactDeep, threadsDir, type ReviewedChange } from '@rigour-labs/core';
import type { Work } from './new-task.js';

const FOLDER = 'briefed';
/** A session untouched this long is over. */
const KEPT_MS = 30 * 24 * 60 * 60 * 1000;

type Told =
    /** Briefed for this work, on this branch. */
    | { goal: string; branch?: string }
    /** Said since, in the same work. */
    | { said: string }
    /** Items given, by id. */
    | { given: string[] }
    /** A file whose word was given, by the agent (`helper`: a subagent's own context) that was told. */
    | { file: string; helper?: string }
    /** The same work went on another branch. */
    | { branch: string }
    /** `context`: what was told is gone from the agent's context, the work is not; `all`: both are. */
    | { forgot: 'context' | 'all' }
    /** The task's briefing is due again at the next moment that can carry it (Cursor says when it shortens, and hears nothing then). */
    | { due: true }
    /** The agent's own review of this change was started by the last prompt; null: another prompt came since. */
    | { reviewing: ReviewedChange | null }
    /** Copied from another session with everything it was told, which is not known here. */
    | { copied: true };

export interface SessionMemory {
    briefed: boolean;
    work: Work;
    branch?: string;
    given: Set<string>;
    due: boolean;
    copied: boolean;
    reviewing?: ReviewedChange;
    knows(file: string, helper?: string): boolean;
}

const fileMark = (file: string, helper = ''): string => `${helper}\u0000${file}`;

function fileOf(cwd: string, session: string): string | undefined {
    const dir = threadsDir(cwd);
    return dir ? path.join(dir, '..', FOLDER, `${createHash('sha1').update(session).digest('hex').slice(0, 16)}.jsonl`) : undefined;
}

function linesOf(file: string): Told[] {
    try {
        return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap(line => {
            try {
                return [JSON.parse(line) as Told];
            } catch {
                return []; // a line another process is still writing
            }
        });
    } catch {
        return [];
    }
}

const empty = () => ({ briefed: false, said: [] as string[], edited: new Set<string>(), branch: undefined as string | undefined, given: new Set<string>(), files: new Set<string>(), due: false, copied: false, reviewing: undefined as ReviewedChange | undefined });

function take(state: ReturnType<typeof empty>, told: Told): ReturnType<typeof empty> {
    if ('goal' in told) return { ...state, briefed: true, said: [told.goal], edited: new Set(), branch: told.branch, due: false };
    if ('forgot' in told) return told.forgot === 'all' ? empty() : { ...state, given: new Set(), files: new Set(), copied: false };
    if ('said' in told) state.said.push(told.said);
    else if ('given' in told) return { ...state, given: new Set([...state.given, ...told.given]), due: false };
    else if ('branch' in told) state.branch = told.branch;
    else if ('due' in told) state.due = true;
    else if ('copied' in told) state.copied = true;
    else if ('reviewing' in told) state.reviewing = told.reviewing ?? undefined;
    else {
        state.files.add(fileMark(told.file, told.helper));
        state.edited.add(told.file);
    }
    return state;
}

/** One session's memory in the repository at `root`, read once per hook. */
export class Session {
    readonly memory: SessionMemory;
    private readonly file?: string;

    constructor(root: string, session: string) {
        this.file = fileOf(root, session);
        const state = (this.file ? linesOf(this.file) : []).reduce(take, empty());
        const inside = (file: string) => { const rel = path.relative(root, file); return rel.startsWith('..') || path.isAbsolute(rel) ? path.basename(file) : rel; };
        this.memory = {
            briefed: state.briefed, branch: state.branch, given: state.given, due: state.due, copied: state.copied, ...(state.reviewing ? { reviewing: state.reviewing } : {}),
            work: { said: state.said.join('\n'), files: [...state.edited].map(inside) },
            knows: (file, helper) => state.files.has(fileMark(file, helper)),
        };
    }

    /** Best effort: a session told twice is the worst case. */
    tell(...told: Told[]): void {
        if (!this.file) return;
        try {
            const first = !fs.existsSync(this.file);
            fs.mkdirSync(path.dirname(this.file), { recursive: true });
            const kept = told.map(line => ('goal' in line || 'said' in line ? redactDeep(line).value : line));
            fs.appendFileSync(this.file, kept.map(line => `${JSON.stringify(line)}\n`).join(''), { mode: 0o600 });
            if (first) forgetOld(path.dirname(this.file));
        } catch {
            // a read-only git directory
        }
    }
}

function forgetOld(dir: string): void {
    for (const name of fs.readdirSync(dir)) {
        const file = path.join(dir, name);
        if (Date.now() - fs.statSync(file).mtimeMs > KEPT_MS) fs.rmSync(file, { force: true });
    }
}
