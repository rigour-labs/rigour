/**
 * A plan as an AI or a person writes one in Markdown, read into what Rigour can hold the work to: steps, the files each
 * touches, how each is proven, and what is not included. Written tolerantly: Claude Code's plan mode, a checklist and a
 * short note all differ, and the whole text is always kept, so what is not understood here is still shown to the AI.
 */
import path from 'path';
import { covers, headingLine, headingName, isGlob } from '../goal/goal.js';
import { linePaths, type RepoFiles } from './plan-paths.js';

export interface PlanStep {
    id: number;
    text: string;
    files: string[];
    /** How the plan says this step is proven. */
    proof?: string;
}

export interface PlanContent {
    goal: string;
    steps: PlanStep[];
    /** Every file, folder or glob the plan means to change; empty holds nobody to files. */
    files: string[];
    notIncluded: Array<{ text: string; paths: string[] }>;
    /** The plan says it adds to the one in force instead of replacing it. */
    adds: boolean;
    text: string;
}

type Section = 'goal' | 'steps' | 'files' | 'proof' | 'excluded' | 'other';

const SECTIONS: Array<[RegExp, Section]> = [
    [/^(?:what(?: is|['’]s) )?(?:not (?:included|in scope|doing|changing|part of)|out[- ]of[- ]scope|non-?goals?|won['’]?t (?:do|change)|exclu(?:ded|sions)|do(?:n['’]t| not) (?:touch|change))/, 'excluded'],
    [/^(?:(?:critical|key|affected|changed|touched|modified|new|relevant) )?files?\b|^(?:in )?scope$|^boundary$|^paths?$/, 'files'],
    [/^(?:proof|tests?|testing|verif(?:y|ication)|validation|how (?:to|we) (?:verify|test|check)|acceptance criteria|done when|definition of done|success criteria)\b/, 'proof'],
    [/^(?:the )?(?:proposed )?(?:steps?|plan|implementation|changes?|approach|tasks?|work|to-?do)\b(?! \d)/, 'steps'],
    [/^(?:goal|objective|summary|overview|context|background|problem|why|motivation|aim)\b/, 'goal'],
];
/** A heading that is a step of its own: `1. Retry`, `Step 2: Label`, `Phase 3`. */
const NUMBERED = /^(?:(?:step|phase|part|task|change|stage|round)\s+)?\d+\s*(?:[.):–—-]\s*|$)(.*)$/i;
const ITEM = /^(\s*)(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.+?)\s*$/;
const LABEL = /^(?:[-*+]\s+)?(?:\*\*|__)?(goal|files?|proof|tests?|verify|verification|check|done when|not included|out of scope)(?:\*\*|__)?\s*:\s*(?:\*\*|__)?\s*(.+)$/i;
const TITLE = /^(?:implementation |the )?plan\b(?: for| to)?\s*[:–—-]?\s*/i;
const ADDS = /\b(?:adds?|adding|extends?|keeps?|on top of|in addition)\b[^.\n]{0,20}\bthe (?:earlier|previous|approved|current|old|original|existing|first) plan\b/i;
/** Work on dependencies writes the manifest, whether or not the plan spells it out. */
const DEPENDENCIES = /\b(?:bump|upgrade|install|add|remove|update|drop)\w*\b[^.\n]{0,40}\b(?:dependenc(?:y|ies)|packages?|librar(?:y|ies)|version)\b|\b(?:npm|pnpm|yarn|bun|pip|uv|poetry|cargo) (?:add|install|i|remove|update|upgrade)\b/i;
const MANIFESTS = new Set(['package.json', 'pyproject.toml', 'requirements.txt', 'go.mod', 'Cargo.toml', 'Gemfile']);
const MAX_GOAL = 160;

const clean = (text: string): string => text.replace(/\*\*|__/g, '').replace(/\s+/g, ' ').trim();
const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

interface Draft { text: string; planned: Set<string>; proof?: string; heading?: boolean; indent?: number }

/** What has been read so far, one line after another. */
class PlanReader {
    title = '';
    goalText = '';
    steps: Draft[] = [];
    /** Headings that are no known section: the steps of a plan that names none. */
    others: Draft[] = [];
    fromGoal = new Set<string>();
    planned = new Set<string>();
    kept = new Set<string>();
    excluded: Array<{ text: string; paths: string[] }> = [];
    proofs: string[] = [];
    private section?: Section;
    private step?: Draft;

    constructor(private readonly repo: RepoFiles) {}

    read(line: string): void {
        const heading = headingLine(line);
        const known = heading && SECTIONS.find(([pattern]) => pattern.test(headingName(heading.text)))?.[1];
        if (heading && (heading.marked || known)) this.heading(heading.text, known, line);
        else if (line.trim()) this.line(line);
    }

    private heading(text: string, known: Section | undefined, line: string): void {
        const named = clean(text);
        if (!this.title && !this.section && /^\s*#\s/.test(line) && !(known && known !== 'steps')) {
            this.title = named.replace(TITLE, '') || ' ';
            return this.paths(line, undefined);
        }
        const numbered = NUMBERED.exec(named);
        const inSteps = this.section === 'steps' && !known;
        if (this.section !== 'excluded' && (numbered || inSteps)) {
            this.open({ text: numbered?.[1] || named, planned: new Set(), heading: true });
            this.section = 'steps';
            return this.paths(line, this.step);
        }
        this.section = known ?? 'other';
        this.step = undefined;
        if (!known) this.others.push(this.step = { text: named, planned: new Set(), heading: true });
        this.paths(line, this.step);
    }

    private open(step: Draft): void {
        this.steps.push(step);
        this.step = step;
    }

    private line(line: string): void {
        const label = LABEL.exec(line.trim());
        if (label) return this.labelled(label[1].toLowerCase(), clean(label[2]), line);
        const item = ITEM.exec(line);
        if (this.section === 'excluded') return this.exclude(clean(item?.[2] ?? line), line);
        if (this.section === 'proof') this.proofs.push(clean(item?.[2] ?? line));
        if (this.section === 'goal' || (!this.section && !item)) this.goalText ||= clean(item?.[2] ?? line);
        if (item && (this.section === 'steps' || !this.section)) this.item(item[1].length, clean(item[2]));
        this.paths(line, this.step);
    }

    /** A list item in the steps: a step of its own, or part of the one above it. */
    private item(indent: number, text: string): void {
        if (this.step?.heading || (this.step && indent > (this.step.indent ?? 0))) return;
        this.open({ text, planned: new Set(), indent });
    }

    private labelled(name: string, text: string, line: string): void {
        if (/^(?:not included|out of scope)$/.test(name)) return this.exclude(text, line);
        if (name === 'goal') this.goalText ||= text;
        else if (!/^files?$/.test(name)) {
            if (this.step) this.step.proof ??= text;
            else this.proofs.push(text);
        }
        this.paths(line, this.step);
    }

    private exclude(text: string, line: string): void {
        const { planned, kept } = linePaths(line, this.repo);
        this.excluded.push({ text, paths: [...new Set([...planned, ...kept])] });
    }

    private paths(line: string, step: Draft | undefined): void {
        const { planned, kept } = linePaths(line, this.repo);
        const into = this.section === 'goal' ? this.fromGoal : this.planned;
        for (const p of planned) { into.add(p); step?.planned.add(p); }
        if (kept.length) this.excluded.push({ text: clean(line).replace(/^(?:[-*+]|\d+[.)])\s+/, ''), paths: kept });
    }

    /** Steps that work on dependencies write the repository's manifests. */
    dependencies(steps: Draft[]): void {
        const manifests = [...this.repo.files].filter(file => MANIFESTS.has(path.posix.basename(file)));
        const meant = manifests.length > 5 ? manifests.filter(file => !file.includes('/')) : manifests;
        for (const step of steps.filter(s => DEPENDENCIES.test(s.text))) for (const file of meant) { step.planned.add(file); this.planned.add(file); }
    }
}

/** A step without its own proof takes the first line of the plan's proof that names it or one of its files. */
function proofFor(step: Draft, id: number, proofs: string[]): string | undefined {
    const stems = [...step.planned].map(file => path.posix.basename(file).replace(/\..*$/, '')).filter(stem => stem.length > 2 && stem !== 'index');
    return step.proof ?? proofs.find(proof => new RegExp(`\\bstep ${id}\\b`, 'i').test(proof) || stems.some(stem => proof.includes(stem)));
}

export function parsePlan(text: string, repo: RepoFiles): PlanContent {
    const reader = new PlanReader(repo);
    let fenced = false;
    for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
        if (/^\s*(?:```|~~~)/.test(line)) { fenced = !fenced; continue; }
        // In a code block only a line that is one path is read: the rest is an example, not the plan.
        if (!fenced) reader.read(line);
        else if (/^\s*[\w.@/-]+\/[\w.@-]+\s*(?:#.*)?$/.test(line)) reader.read(line);
    }
    const drafts = reader.steps.length ? reader.steps : reader.others;
    reader.dependencies(drafts);
    const files = reader.planned.size ? [...reader.planned] : [...reader.fromGoal];
    const read = drafts.map((step, i) => {
        const proof = proofFor(step, i + 1, reader.proofs);
        return { id: i + 1, text: step.text, files: [...step.planned], ...(proof ? { proof } : {}) };
    });
    // A file the plan both changes and mentions under "not included" is planned: the note is about what is done in it.
    const notIncluded = reader.excluded.map(e => ({ text: e.text, paths: e.paths.filter(p => !files.includes(p)) }));
    const goal = reader.title.trim() || reader.goalText.split(/(?<=[.!?])\s/)[0] || read[0]?.text || '';
    const steps = read.length ? read : [{ id: 1, text: cut(goal, MAX_GOAL), files, ...(reader.proofs[0] ? { proof: reader.proofs[0] } : {}) }]; // a plan without steps is one
    return { goal: cut(goal, MAX_GOAL), steps, files, notIncluded, adds: ADDS.test(text), text };
}

/** How narrow a pattern is: a path's own name beats the folder it is in, and a folder the one above it. */
const narrowness = (pattern: string): number => pattern.split('/').length * 2 - (isGlob(pattern) ? 1 : 0);

/** Where the plan puts a file: planned, kept out by name, or not mentioned. The narrowest word on it counts. */
export function placeOf(plan: Pick<PlanContent, 'files' | 'notIncluded'>, file: string): { planned?: string; excluded?: string } {
    const best = (patterns: string[]) => patterns.filter(p => covers(p, file)).sort((a, b) => narrowness(b) - narrowness(a))[0];
    const planned = best(plan.files);
    const kept = plan.notIncluded.flatMap(e => e.paths.map(p => ({ p, text: e.text }))).filter(e => covers(e.p, file)).sort((a, b) => narrowness(b.p) - narrowness(a.p))[0];
    if (kept && (!planned || narrowness(kept.p) > narrowness(planned))) return { excluded: kept.text };
    return planned ? { planned } : {};
}
