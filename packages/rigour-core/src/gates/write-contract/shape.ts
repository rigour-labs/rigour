/**
 * What the row flow knows about a value: the rows it can hold, and how deeply they are nested.
 *
 * A shape is a list of alternatives, each the set of rows one run of the code can produce: a conditional, or two call
 * sites passing different arrays, give two alternatives, judged one at a time. Depth 0 is one row (each alternative
 * a variant of it), 1 an array of rows, 2 an array of arrays (chunks or groups), and `record` a groupBy result.
 *
 * The flow is bounded: steps, files and call-site hops. Past a bound it throws `LimitReached` naming that bound, and the
 * write it was following is counted as not judged, never guessed.
 */
import ts from 'typescript';
import type { Row } from './rows.js';
import type { Sources } from './sources.js';
import { unjudgedLabel } from './unjudged.js';

export interface Shape {
    alternatives: Row[][];
    depth: number;
    record?: boolean;
}

/** A parameter bound to the argument a call passed, read where the call is. */
export type Env = ReadonlyMap<ts.ParameterDeclaration, { argument: ts.Expression | undefined; env: Env } | { element: ts.Expression; env: Env }>;

export interface FlowState {
    sources: Sources;
    /** By file, the lines the rows were read from: a change to any of them puts the finding in the change. */
    lines: Map<string, Set<number>>;
    /** By key, where a key only some rows set was made optional (a conditional spread, an `if` that sets it). */
    origins: Map<string, { file: string; line: number }[]>;
    steps: number;
    files: Set<string>;
}

export interface Flow { state: FlowState; env: Env; hops: number }

/**
 * A bound the flow reached; `note` says which when a plain "too far to follow" would not. `unsearched`: importers could
 * not be searched at all (no git repository, git failing, a read that failed), as against a bound reached while following.
 */
export class LimitReached extends Error {
    constructor(readonly note?: string, readonly unsearched = false) {
        super(note ?? 'limit reached');
    }
}

const MAX_ALTERNATIVES = 32;
/** What a write past one of the flow's own bounds is said as, before the bound it reached. */
const TOO_FAR = unjudgedLabel('limit');

export function newFlow(sources: Sources, home: ts.SourceFile): Flow {
    return { state: { sources, lines: new Map(), origins: new Map(), steps: 0, files: new Set([home.fileName]) }, env: new Map(), hops: 0 };
}

/** One step of the flow at this node: counted against the bounds, and its lines kept. */
export function step(flow: Flow, node: ts.Node): void {
    const state = flow.state;
    const bounds = state.sources.bounds;
    // The steps are the same in every run, so past them `rigour check` would stop too: no hint.
    if (++state.steps > bounds.flowSteps) throw new LimitReached(`${TOO_FAR}: more than ${bounds.flowSteps} steps`);
    const source = node.getSourceFile();
    state.files.add(source.fileName);
    if (state.files.size > bounds.flowFiles) throw new LimitReached(`${TOO_FAR}: more than ${bounds.flowFiles} files${bounds.hint}`);
    const lines = state.lines.get(source.fileName) ?? new Set<number>();
    state.lines.set(source.fileName, lines);
    const first = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    const last = source.getLineAndCharacterOfPosition(node.getEnd()).line + 1;
    for (let line = first; line <= last; line++) lines.add(line);
}

/** Keys this node makes optional: where a finding about one of them belongs. */
export function optional(flow: Flow, keys: string[], node: ts.Node): void {
    const source = node.getSourceFile();
    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    for (const key of keys) {
        const origins = flow.state.origins.get(key) ?? [];
        origins.push({ file: source.fileName, line });
        flow.state.origins.set(key, origins);
    }
}

/** One more call-site hop (a parameter followed to the arguments passed to it). */
export function hop(flow: Flow): Flow {
    const bounds = flow.state.sources.bounds;
    if (flow.hops >= bounds.flowHops) throw new LimitReached(`${TOO_FAR}: more than ${bounds.flowHops} calls deep${bounds.hint}`);
    return { ...flow, hops: flow.hops + 1 };
}

export function oneRow(variants: Row[]): Shape {
    return { alternatives: variants.map(variant => [variant]), depth: 0 };
}

/** Either shape: their alternatives side by side. Shapes of different depths make an unknown one. */
export function either(shapes: (Shape | undefined)[]): Shape | undefined {
    const [first] = shapes;
    if (!first || shapes.some(shape => !shape || shape.depth !== first.depth || !!shape.record !== !!first.record)) return undefined;
    return bounded({ alternatives: shapes.flatMap(shape => shape!.alternatives), depth: first.depth, record: first.record });
}

/** An array whose elements are each of these shapes, in order (an array literal, a concat). */
export function arrayOf(elements: (Shape | undefined)[]): Shape | undefined {
    const [first] = elements;
    if (!first || elements.some(e => !e || e.record || e.depth !== first.depth)) return undefined;
    let alternatives: Row[][] = [[]];
    for (const element of elements as Shape[]) {
        alternatives = alternatives.flatMap(rows => element.alternatives.map(more => [...rows, ...more]));
        if (alternatives.length > MAX_ALTERNATIVES) throw new LimitReached();
    }
    return { alternatives, depth: first.depth + 1 };
}

/** An array of any number of elements of these shapes (a `.map`, or pushes in a loop): every row in one alternative. */
export function manyOf(elements: (Shape | undefined)[]): Shape | undefined {
    const [first] = elements;
    if (!first || elements.some(e => !e || e.record || e.depth !== first.depth)) return undefined;
    return { alternatives: [(elements as Shape[]).flatMap(e => e.alternatives.flat())], depth: first.depth + 1 };
}

/** One element of an array of this shape. */
export function elementOf(shape: Shape | undefined): Shape | undefined {
    return shape && shape.depth > 0 && !shape.record ? { alternatives: shape.alternatives, depth: shape.depth - 1 } : undefined;
}

/** The same rows one level deeper (chunked or grouped). */
export function nested(shape: Shape | undefined, record = false): Shape | undefined {
    return shape && shape.depth > 0 && !shape.record ? { alternatives: shape.alternatives, depth: shape.depth + 1, record } : undefined;
}

function bounded(shape: Shape): Shape {
    if (shape.alternatives.length > MAX_ALTERNATIVES) throw new LimitReached();
    return shape;
}
