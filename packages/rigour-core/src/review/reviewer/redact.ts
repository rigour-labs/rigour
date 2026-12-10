/**
 * What leaves a review, with anything Rigour's own secret scanner (hooks/input-validator.ts, the DLP check) or the
 * token shapes it lacks (secret-shapes.ts) find replaced by `[redacted: <kind>]`: what is stored, printed or posted.
 * Every judge, always: a read-only judge can read a home directory too. The judge's raw answer is what Rigour checks
 * quotes against, so a finding on a committed secret stays verified; a stored verdict carries which redacted quotes
 * were confirmed, and a reused one is never matched against the checkout through a redacted quote. Only the count and
 * the kinds leave this file, never a value. JSON is redacted string by string, so it still parses.
 */
import { scanInputForCredentials } from '../../hooks/input-validator.js';
import { loginVariableRefusal, ownLoginValues, secretName } from './judge-env.js';
import { judgeIsolation } from './judge-isolation.js';
import { appliedProfile } from '../../utils/profile.js';
import { codexModel } from './codex-model.js';
import { codexHomeOf } from './cli-leftovers.js';
import { shapeMatches } from './secret-shapes.js';
import type { Verify } from './verdict.js';

/**
 * The judges' kept login values (judge-env.ts) and the codex provider key, in every form a judge could print them,
 * redacted wherever they appear. The provider key is read from each Codex home a judge runs with: the person's, and
 * the one a profile gives the judge (judge-isolation.ts), so redaction reads the same home as the run (run-code.ts).
 */
function loginValues(env: NodeJS.ProcessEnv = process.env): string[] {
    const homes = new Set([codexHomeOf(undefined), codexHomeOf(judgeIsolation('codex', appliedProfile(), undefined, env).env)]);
    const keys = [...homes].map(home => codexModel(home).keyVariable).filter((name): name is string => !!name && !loginVariableRefusal('codex', name));
    return ownLoginValues(env, keys);
}

/** A copy of a text with some characters left out, and where each kept character is in the original. */
interface View { text: string; at: number[] }

/** `text` without the characters `drop` names, mapped back character by character. */
function viewOf(text: string, drop: (i: number) => boolean): View {
    const at: number[] = [];
    let kept = '';
    for (let i = 0; i < text.length; i++) {
        if (drop(i)) continue;
        at.push(i);
        kept += text[i];
    }
    return { text: kept, at };
}

const HEX_DIGITS = /^[0-9a-f]+$/i;
/**
 * The hex column: groups of 2 to 16 hex digits (`xxd -g1` to `-g8`), each separated by exactly one space. A space ends
 * every group, so no run of digits can be read two ways: matching is linear in the line.
 */
const HEX_GROUPS = /^[0-9a-f]{2,16}(?: [0-9a-f]{2,16})*$/i;

/**
 * Where an `xxd` dump line keeps its hex and its text: after a hex offset and `: `, the hex groups, two spaces (more on
 * a short last line, whose padding is not text), then the text. Read by hand, in one pass over the line: a judge's text
 * must never make redaction slow.
 */
function xxdColumns(line: string): { hex: [number, number]; text: [number, number] } | undefined {
    const colon = line.indexOf(': ');
    if (colon < 6 || !HEX_DIGITS.test(line.slice(0, colon))) return undefined;
    const gap = line.indexOf('  ', colon + 2);
    if (gap < 0 || !HEX_GROUPS.test(line.slice(colon + 2, gap))) return undefined;
    let text = gap;
    while (line[text] === ' ') text++;
    return text < line.length ? { hex: [colon + 2, gap], text: [text, line.length] } : undefined;
}

/**
 * The views a kept value is looked for in: the text as it is; without whitespace, so a value wrapped across lines
 * (`openssl base64` at 64 columns, Python's encodebytes at 76) or grouped (`xxd -p`, hex in pairs) is found; and an
 * `xxd` dump's hex column and its text column, each read across its lines without the offsets.
 */
function views(text: string): View[] {
    const all = viewOf(text, () => false);
    const space = viewOf(text, i => /\s/.test(text[i]));
    const hexColumn = new Uint8Array(text.length);
    const textColumn = new Uint8Array(text.length);
    for (let start = 0; start <= text.length;) {
        const end = text.indexOf('\n', start) === -1 ? text.length : text.indexOf('\n', start);
        const columns = xxdColumns(text.slice(start, end));
        if (columns) {
            hexColumn.fill(1, start + columns.hex[0], start + columns.hex[1]);
            textColumn.fill(1, start + columns.text[0], start + columns.text[1]);
        }
        start = end + 1;
    }
    const xxd = hexColumn.includes(1) ? [viewOf(text, i => !hexColumn[i] || /\s/.test(text[i])), viewOf(text, i => !textColumn[i])] : [];
    return [all, space, ...xxd];
}

/**
 * Every place a kept login value appears in `text`, in any of its views: no name or shape around it is needed. A match
 * in a view is the span of the original text from its first character to its last, line breaks and offsets included.
 */
function loginMatches(text: string, logins: string[]): Array<{ type: string; start: number; end: number }> {
    if (!logins.length) return [];
    const found: Array<{ type: string; start: number; end: number }> = [];
    for (const view of views(text)) {
        for (const value of logins) {
            for (let at = view.text.indexOf(value); at !== -1; at = view.text.indexOf(value, at + value.length)) {
                found.push({ type: 'reviewer_login', start: view.at[at], end: view.at[at + value.length - 1] + 1 });
            }
        }
    }
    return found;
}

export interface Redaction { text: string; count: number }

/** Not a secret, though the scanner reports it: who and where to ssh to. */
const NOT_SECRETS = new Set(['ssh_credentials']);

/** An env-style line is a secret only when its name says so (`PWD=/var/folders/…` is not), or a shape is in its value. */
function secretEnvLine(match: string): boolean {
    return secretName(match.slice(0, match.indexOf('=')).trim());
}

/** Every span to redact in `text` (already normalized), overlapping ones merged into the first, which covers them all. */
function spans(text: string, logins: string[]): Array<{ type: string; start: number; end: number }> {
    const scanned = scanInputForCredentials(text, { use_learned_feedback: false }).detections
        .filter(d => d.position && !NOT_SECRETS.has(d.type) && (d.type !== 'env_variable' || secretEnvLine(text.slice(d.position.start, d.position.end))))
        .map(d => ({ type: d.type, start: d.position!.start, end: blockEnd(text, d.type, d.position!.end) }));
    const all = [...scanned, ...shapeMatches(text), ...loginMatches(text, logins)].map(span => ({ ...span, end: valueEnd(text, span.end) })).sort((x, y) => x.start - y.start || y.end - x.end);
    const kept: typeof all = [];
    for (const span of all) {
        const last = kept[kept.length - 1];
        // An overlapping span joins the first, which grows to cover both: none of either is left.
        if (last && span.start < last.end) last.end = Math.max(last.end, span.end);
        else kept.push({ ...span });
    }
    return kept;
}

/** A match that stops inside a value (a pattern's fixed length, `{40}`) runs to the value's end: none of it is left. */
function valueEnd(text: string, end: number): number {
    while (end < text.length && /[A-Za-z0-9/+=_.~-]/.test(text[end])) end++;
    return end;
}

const INVISIBLE = /[\u200B\u200C\u200D\uFEFF\u202A-\u202E\u061C\u2066-\u2069]/;

/**
 * `text` as the scanner reads it (zero-width and bidi characters removed), and where each of its characters is in
 * `text`; no map when NFC changes the text too (then positions cannot be carried back).
 */
function scannable(text: string): { scanned: string; at?: number[] } {
    const at: number[] = [];
    let stripped = '';
    for (let i = 0; i < text.length; i++) {
        if (INVISIBLE.test(text[i])) continue;
        at.push(i);
        stripped += text[i];
    }
    const scanned = stripped.normalize('NFC');
    return scanned === stripped ? { scanned, at } : { scanned };
}

/**
 * `text` with every secret replaced, and how many there were. Invisible characters are removed only inside what is
 * redacted; the rest of the text stays as it was (when NFC would change it, the scanner's text is what is returned).
 */
function redactText(text: string, logins: string[]): Redaction {
    const { scanned, at } = scannable(text);
    const found = spans(scanned, logins);
    if (found.length === 0) return { text, count: 0 };
    let out = at ? text : scanned;
    for (const d of [...found].reverse()) {
        const [start, end] = at ? [at[d.start], at[d.end - 1] + 1] : [d.start, d.end];
        out = `${out.slice(0, start)}[redacted: ${d.type}]${out.slice(end)}`;
    }
    return { text: out, count: found.length };
}

/** Where a match ends: a private key's header is what the scanner matches, and the key runs to its END line. */
function blockEnd(text: string, type: string, end: number): number {
    if (type !== 'private_key') return end;
    const footer = /-----END [A-Z ]*PRIVATE KEY-----/.exec(text.slice(end));
    return footer ? end + footer.index + footer[0].length : text.length;
}

/** How many values were redacted so far, and the login values to redact (read once per call from outside). */
interface Tally { count: number; logins: string[] }

/** A parsed JSON value with every string redacted; a string that is itself JSON is redacted inside. */
function redactValue(value: unknown, tally: Tally): unknown {
    if (typeof value === 'string') {
        const nested = jsonOf(value);
        if (nested !== undefined) {
            // Re-written only when something inside was redacted: a quote that merely looks like JSON stays byte for byte.
            const inner = { count: 0, logins: tally.logins };
            const done = redactValue(nested, inner);
            tally.count += inner.count;
            return inner.count ? JSON.stringify(done) : value;
        }
        const done = redactText(value, tally.logins);
        tally.count += done.count;
        return done.text;
    }
    if (Array.isArray(value)) return value.map(v => redactValue(v, tally));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactValue(v, tally)]));
    return value;
}

function jsonOf(text: string): unknown {
    const trimmed = text.trim();
    if (!/^[[{]/.test(trimmed)) return undefined;
    try {
        return JSON.parse(trimmed);
    } catch {
        return undefined;
    }
}

/** A CLI's output: a JSON line is redacted value by value, and each run of other lines as one text (a key spans lines). */
function redactOutput(output: string, logins: string[]): Redaction {
    const tally = { count: 0, logins };
    const out: string[] = [];
    let plain: string[] = [];
    const flush = () => {
        if (plain.length === 0) return;
        const done = redactText(plain.join('\n'), logins);
        tally.count += done.count;
        out.push(done.text);
        plain = [];
    };
    for (const line of output.split('\n')) {
        const parsed = jsonOf(line);
        if (parsed === undefined) {
            plain.push(line);
            continue;
        }
        flush();
        const inner = { count: 0, logins };
        const done = redactValue(parsed, inner);
        tally.count += inner.count;
        out.push(inner.count ? JSON.stringify(done) : line);
    }
    flush();
    return { text: tally.count ? out.join('\n') : output, count: tally.count };
}

/** A judge's run with its output and errors redacted, and how many values were. */
export function redactRun<T extends { stdout: string; stderr: string }>(run: T): T & { redacted: number } {
    const logins = loginValues();
    const stdout = redactOutput(run.stdout, logins);
    const stderr = redactOutput(run.stderr, logins);
    return { ...run, stdout: stdout.text, stderr: stderr.text, redacted: stdout.count + stderr.count };
}

/** The caveat a review carries when it redacted any value. */
export function redactionCaveat(count: number): string | undefined {
    return count ? `the judge's answer contained ${count} secret-like value${count === 1 ? '' : 's'}; redacted` : undefined;
}

/** Any value (a verdict, an accounting, a result) with every string in it redacted, and how many values were. */
export function redactDeep<T>(value: T): { value: T; count: number } {
    const tally = { count: 0, logins: loginValues() };
    const done = redactValue(value, tally) as T;
    return { value: tally.count ? done : value, count: tally.count };
}

const REDACTED = /\[redacted: [a-z0-9_]+\]/;
const quoteKey = (file: string, line: number | undefined, quote: string) => JSON.stringify([file, line ?? null, redactDeep(quote).value]);

/** `verify`, recording each confirmed quote that holds a secret, as it will be stored (redacted): kept with the verdict. */
export function confirmingVerifier(verify: Verify): { verify: Verify; confirmed: () => string[] } {
    const confirmed = new Set<string>();
    return {
        verify: (file, line, quote) => {
            const ok = verify(file, line, quote);
            if (ok && quote !== undefined && redactDeep(quote).count) confirmed.add(quoteKey(file, line, quote));
            return ok;
        },
        confirmed: () => [...confirmed],
    };
}

/** For a stored verdict: a redacted quote is confirmed only when its review confirmed it; any other is checked as ever. */
export function storedVerifier(verify: Verify, confirmed: string[] | undefined): Verify {
    const known = new Set(confirmed ?? []);
    return (file, line, quote) => (quote !== undefined && REDACTED.test(quote) ? known.has(quoteKey(file, line, quote)) : verify(file, line, quote));
}
