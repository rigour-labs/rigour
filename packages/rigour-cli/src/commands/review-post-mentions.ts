/**
 * Text that ends up in a pull request comment, made safe to post: an `@name` (or `&#64;name`, `&#x40;name`,
 * `&commat;name`) outside code would notify that person or team, and much of a comment is not Rigour's own words (a
 * model's finding, a file name or a lesson from the pull request). Each becomes `@` and a zero-width joiner, which
 * reads the same and notifies nobody. Code is left exactly as written, as CommonMark reads it: a fenced block, and an
 * inline code span (a backtick run closed by the next run of the same length; a backslash-escaped backtick opens
 * nothing). GitHub never notifies from code. The rest of the markdown stays.
 */
const ZWJ = '‍';
const MENTION = /(?:@|&(?:#0*64|#x0*40|commat);)(?=[A-Za-z0-9])/gi;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const ASCII_PUNCTUATION = /[!-/:-@[-`{-~]/;

export function withoutMentions(text: string): string {
    const out: string[] = [];
    let prose: string[] = [];
    let fence: string | undefined;
    const flush = () => {
        if (prose.length) out.push(inline(prose.join('\n')));
        prose = [];
    };
    for (const line of text.split('\n')) {
        const marker = FENCE.exec(line)?.[1];
        if (fence) {
            out.push(line);
            if (marker && marker[0] === fence[0] && marker.length >= fence.length && /^ {0,3}[`~]+[ \t]*$/.test(line)) fence = undefined;
        } else if (marker && !(marker[0] === '`' && line.slice(line.indexOf(marker) + marker.length).includes('`'))) {
            flush();
            fence = marker;
            out.push(line);
        } else {
            prose.push(line);
        }
    }
    flush();
    return out.join('\n');
}

/** Prose with inline code spans: mentions neutralised outside the spans only. */
function inline(text: string): string {
    let out = '';
    let plain = '';
    let i = 0;
    while (i < text.length) {
        if (text[i] === '\\' && ASCII_PUNCTUATION.test(text[i + 1] ?? '')) {
            plain += text.slice(i, i + 2);
            i += 2;
        } else if (text[i] === '`') {
            const run = /^`+/.exec(text.slice(i))![0];
            const close = closingRun(text, i + run.length, run.length);
            if (close === -1) {
                plain += run;
                i += run.length;
            } else {
                out += neutral(plain) + text.slice(i, close + run.length);
                plain = '';
                i = close + run.length;
            }
        } else {
            plain += text[i++];
        }
    }
    return out + neutral(plain);
}

/** Where the backtick run of exactly `length` that closes a span starts, or -1. */
function closingRun(text: string, from: number, length: number): number {
    const runs = /`+/g;
    runs.lastIndex = from;
    for (let m = runs.exec(text); m; m = runs.exec(text)) if (m[0].length === length) return m.index;
    return -1;
}

function neutral(text: string): string {
    return text.replace(MENTION, '@' + ZWJ);
}
