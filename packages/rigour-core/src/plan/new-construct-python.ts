/** New locks, shared state, caches, retries, timers and background work in Python (new-construct.ts), by the lines that make them. */
import { tripleQuotedLines } from '../gates/hallucinated-imports/python-source.js';
import { codeColumns } from '../utils/code-mask.js';
import type { FileChange, Found } from './new-behaviour.js';
import { ATTEMPT, CACHE_NAME, type ConstructKind } from './new-construct.js';

/** What makes each, by its whole name: `Lock` of the project's own is not one. */
const MAKES: Array<[ConstructKind, RegExp]> = [
    ['lock', /^(?:threading|multiprocessing|asyncio|anyio|trio|gevent\.lock|filelock|portalocker)\.(?:[\w.]+\.)?(?:R?Lock|\w*Semaphore|Condition|Barrier|Event|(?:Soft)?FileLock|CapacityLimiter)$|^fcntl\.(?:flock|lockf)$/],
    ['background work', /^(?:threading\.Thread|multiprocessing\.(?:Process|Pool)|concurrent\.futures\.\w+PoolExecutor|_thread\.start_new_thread|asyncio\.(?:create_task|ensure_future|to_thread|run_coroutine_threadsafe))$|(?:^|\.)(?:run_in_executor|(?:loop|get_running_loop|get_event_loop)\.create_task|background_tasks\.add_task)$/],
    ['timer', /^(?:threading\.Timer|(?:time|asyncio|anyio|trio|gevent)\.sleep|sched\.scheduler|signal\.alarm)$/],
    ['cache', /^(?:functools\.(?:lru_)?cache|cachetools\.(?:\w+Cache|cached|cachedmethod)|async_lru\.alru_cache|joblib\.Memory)$/],
    ['retry', /^(?:tenacity\.(?:retry|\w*Retrying)|backoff\.on_\w+|retry(?:ing)?\.\w+|urllib3\.(?:[\w.]+\.)?Retry)$/],
    ['shared state', /^(?:contextvars\.ContextVar|threading\.local)$/],
];
const CONTAINER = /^(?:\{|\[|(?:\w+\.)?(?:dict|list|set|defaultdict|OrderedDict|deque|Counter|WeakKeyDictionary|WeakValueDictionary|count)\()/;
const EMPTY = /^(?:\{\s*\}|\[\s*\]|(?:\w+\.)?(?:dict|list|set|defaultdict|OrderedDict|WeakKeyDictionary|WeakValueDictionary)\([\w.]*\))\s*(?:#.*)?$/;
const CHANGES = 'append|appendleft|add|update|setdefault|pop|popitem|popleft|extend|clear|insert|remove|discard|move_to_end|subtract';

const indentOf = (line: string): number => line.length - line.trimStart().length;

/** A stretch of the file that belongs to a function. */
export interface Body { line: number; last: number; isClass: boolean }

/** What each imported name stands for: `th` is `threading`, `Lock` is `threading.Lock`. */
function importsOf(text: string): Map<string, string> {
    const names = new Map<string, string>();
    for (const [, module, list] of text.matchAll(/^[ \t]*from[ \t]+([\w.]+)[ \t]+import[ \t]+(\([^)]*\)|[^\n#]+)/gm)) {
        for (const [, name, as] of list.matchAll(/(\w+)(?:\s+as\s+(\w+))?/g)) names.set(as ?? name, `${module}.${name}`);
    }
    for (const [, list] of text.matchAll(/^[ \t]*import[ \t]+([\w., \t]+)/gm)) {
        for (const [, name, as] of list.matchAll(/([\w.]+)(?:\s+as\s+(\w+))?/g)) names.set(as ?? name.split('.')[0], as ? name : name.split('.')[0]);
    }
    return names;
}

/** The whole names of what a line calls, decorates with or hands on as a default factory. */
function called(line: string, isCode: (col: number) => boolean, imports: Map<string, string>): string[] {
    return [...line.matchAll(/(?:^\s*@|\bdefault_factory\s*=\s*|(?<![\w.]))([A-Za-z_][\w.]*(?:\(\)\.\w+)?)(?=\s*(?:\(|$|[,)]))/g)]
        .filter(at => isCode(at.index + at[0].length - 1) && (/^\s*@|=/.test(at[0]) || /^\s*\(/.test(line.slice(at.index + at[0].length))))
        .map(([, name]) => name.replace('()', '')).map(name => name.replace(/^\w+/, first => imports.get(first) ?? first));
}

/** The name a line gives a value to, and the value: `_seen: set[str] = set()`, `self._cache = {}`. */
function assigned(line: string): { name: string; own: boolean; typed: string; value: string } | undefined {
    const at = /^\s*(self\.|cls\.)?([A-Za-z_]\w*)\s*(?::\s*([^=]+?))?\s*=(?!=)\s*(.+)$/.exec(line);
    return at ? { name: at[2], own: !!at[1], typed: at[3] ?? '', value: at[4] } : undefined;
}

/** Whether a function changes what `name` holds; one with a `name` of its own does not. */
function changedIn(change: FileChange, bodies: Body[], name: string, value: string, prefix = ''): boolean {
    const at = String.raw`(?<![\w.])${prefix}${name}`;
    const filled = new RegExp(String.raw`${at}\[.+\]\s*(?:[-+*/|&]|\/\/)?=(?!=)|${at}(?:\[.+\])?\.(?:${CHANGES})\(|\bdel\s+${at}\[${/\bcount\(/.test(value) ? String.raw`|\bnext\(${at}\)` : ''}`);
    const set = new RegExp(String.raw`^\s*global\b.*\b${name}\b`);
    const its = new RegExp(String.raw`^\s*(?:for\s+(?:\w+\s*,\s*)*)?${name}\s*(?::[^=]+)?(?:=(?!=)|,|\bin\b)|\bas\s+${name}\b|^\s*(?:async\s+)?def\b.*[(,]\s*\*{0,2}${name}\s*[:=,)]`);
    return bodies.filter(body => !body.isClass).some(body => {
        const lines = change.lines.slice(body.line - 1, body.last);
        if (!prefix && lines.some(line => set.test(line))) return true;
        return CONTAINER.test(value) && lines.some(line => filled.test(line)) && (!!prefix || !lines.some(line => its.test(line)));
    });
}

/** State that outlives a call: a module's own variable, or a class's, that a function changes; and a cache kept on an object. */
function stateAt(change: FileChange, line: number, text: string, bodies: Body[]): Found | undefined {
    const at = assigned(text);
    if (!at || change.had(new RegExp(String.raw`(?:^|[\s.])${at.name}\s*(?::[^=]+)?=(?!=)`))) return undefined;
    const found = (kind: ConstructKind): Found => ({ line, last: line, kind, names: [at.name] });
    const inside = bodies.filter(body => body.line < line && line <= body.last).at(-1);
    if (at.own) return CACHE_NAME.test(at.name) && EMPTY.test(at.value) ? found('cache') : undefined;
    if (!inside && indentOf(text) === 0 && changedIn(change, bodies, at.name, at.value)) return found(CACHE_NAME.test(at.name) ? 'cache' : 'shared state');
    // A field with a type is a dataclass's or a model's, which gives each object its own.
    const ofClass = inside?.isClass && (!at.typed || /ClassVar/.test(at.typed));
    return ofClass && changedIn(change, bodies, at.name, at.value, String.raw`(?:self|cls|\w+)\.`) && !change.lines.some(other => new RegExp(String.raw`^\s*self\.${at.name}\s*(?::[^=]+)?=(?!=)`).test(other)) ? found('shared state') : undefined;
}

/** A loop that does one thing until it works: counted as tries, or left from inside its `try`, or waiting between. One that tries another thing each time is none. */
function triesAgain(lines: string[]): boolean {
    const [head, ...body] = lines.map(line => line.replace(/#.*$/, ''));
    if (!/^\s*(?:for\s+\w+\s+in\s+(?:range|itertools\.count|count)\(|while\b)/.test(head)) return false;
    const caught = body.findIndex(line => /^\s*except\b/.test(line));
    const waits = body.some(line => /\bsleep\(/.test(line));
    const leaves = (part: string[]) => part.some(line => /^\s*(?:return|break)\b/.test(line));
    if (ATTEMPT.test(head) && /range\(|count\(|[<>=]|while\s+\w+\s*:/.test(head)) return caught >= 0 || waits || leaves(body);
    if (caught < 0) return false;
    const from = body.slice(0, caught).findLastIndex(line => /^\s*try\s*:/.test(line));
    const after = body.slice(caught).findIndex(line => /^\s*else\s*:/.test(line) && indentOf(line) === indentOf(body[caught]));
    const counter = /^\s*for\s+(\w+)/.exec(head)?.[1];
    if (from < 0 || (counter && counter !== '_' && body.slice(from, caught).some(line => new RegExp(String.raw`\b${counter}\b`).test(line)))) return false;
    return waits || leaves(body.slice(from, caught)) || (after >= 0 && leaves(body.slice(caught + after)));
}

/** Every such construct on an added line, `bodies` being the file's functions and classes, `endOf` the end of a block. */
export function pythonConstructs(change: FileChange, bodies: Body[], endOf: (line: number) => number): Found[] {
    const quoted = tripleQuotedLines(change.lines);
    const imports = importsOf(change.lines.join('\n'));
    const found: Found[] = [];
    for (const line of [...change.added].sort((a, b) => a - b)) {
        // A docstring's first line has its opening quotes on it.
        const text = (change.lines[line - 1] ?? '').replace(/("""|''').*?\1/g, '""').replace(/("""|''').*$/, '""');
        if (!text.trim() || quoted.has(line - 1) || /^\s*(?:#|from\b|import\b)/.test(text) || change.renamed(line)) continue;
        const last = endOf(line);
        if (/^\s*(?:for|while)\b/.test(text) && !change.took(text) && triesAgain(change.lines.slice(line - 1, last))) {
            found.push({ line, last, kind: 'retry' });
            continue;
        }
        const names = called(text, codeColumns(text, 'py'), imports);
        const made = MAKES.map(([kind, pattern]) => ({ kind, name: names.find(name => pattern.test(name)) })).find(at => at.name);
        const short = made?.name?.split('.').at(-1);
        const given = assigned(text)?.name;
        if (made && !change.had(new RegExp(String.raw`(?<!import .*)\b${short}\b`)) && !/\bsleep\(0\)/.test(text)) found.push({ line, last: line, kind: made.kind, ...(given ? { names: [given] } : {}) });
        else if (!made) found.push(...[stateAt(change, line, text, bodies)].filter(at => !!at));
    }
    return found;
}
