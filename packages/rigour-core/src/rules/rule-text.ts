/**
 * Where a written rule stands in its file, and the same file with that rule worded another way. A rule's words are its
 * leading lines: what hangs under them (nested points, an example, a "Why:" paragraph) stays as it is. The new words
 * take the old ones' place with the file's own marker, indentation, wrapping and line endings, and the result is read
 * again: when anything but that one rule would read differently, nothing is written.
 */
import { rulesIn, type RepoRule } from '../review-learning/repo-rules.js';

export interface RuleWords {
    /** The words on one line, as a rule is read. */
    text: string;
    /** Its lines, counted from 0. */
    first: number;
    last: number;
}

/** What a rule's first line opens with that is not its words: a list marker, a task's box. */
const MARKER = /^\s*(?:(?:[-*]|\d+[.)])\s+)?(?:\[[ xX]\]\s+)?/;
/** A line that is no more of the rule's words: a gap, a nested point, a fence, a table, a tag, a quote, a heading, an import. */
const NOT_ITS_WORDS = /^\s*$|^\s*(?:[-*+]|\d+[.)])\s|^\s*(?:```|~~~|\||<|>)|^#{1,6}\s|^@\S+\s*$/;
/** A tag alone on its line around a rule (`<important>`). */
const TAG_LINE = /^\s*<[^>]+>\s*$/;
/** A word that would read as a marker, a heading or a fence at the start of a line. */
const OPENS_A_BLOCK = /^(?:[-*+]$|[>|<@#]|```|~~~|\d+[.)]$)/;

const plain = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** The words of `rule` in `lines`; undefined when they are not there as the rule reads. */
export function wordsOf(lines: string[], rule: Pick<RepoRule, 'line' | 'text'>): RuleWords | undefined {
    let first = (rule.line ?? 1) - 1;
    while (TAG_LINE.test(lines[first] ?? '')) first++;
    let last = first;
    while (last + 1 < lines.length && !NOT_ITS_WORDS.test(lines[last + 1])) last++;
    const text = plain([(lines[first] ?? '').replace(MARKER, ''), ...lines.slice(first + 1, last + 1)].join(' '));
    return text && rule.text.includes(text) ? { text, first, last } : undefined;
}

/** `words` as lines no wider than `width`, never cut inside backticks nor so that a line starts what is not a sentence. */
function wrapped(words: string, lead: string, indent: string, width: number): string[] {
    const lines: string[] = [];
    let line = lead;
    let empty = true;
    for (const word of words.match(/(?:`[^`]*`|\S)+/g) ?? []) {
        if (!empty && line.length + 1 + word.length > width && !OPENS_A_BLOCK.test(word)) {
            lines.push(line);
            line = indent;
            empty = true;
        }
        line += `${empty ? '' : ' '}${word}`;
        empty = false;
    }
    return [...lines, line];
}

/** The lines that say `next` where `old` stands now, laid out as they were. */
function relaid(lines: string[], old: RuleWords, next: string): string[] {
    const was = lines.slice(old.first, old.last + 1);
    const lead = MARKER.exec(was[0])![0];
    const bare = was.map(line => line.replace(/\r$/, ''));
    const width = was.length > 1 ? Math.max(...bare.map(line => line.length)) : Infinity;
    const now = wrapped(next, lead, /^\s*/.exec(bare[1] ?? '')![0], width);
    const [ending, lastEnding] = [was[0], was[was.length - 1]].map(line => (line.endsWith('\r') ? '\r' : ''));
    return now.map((line, i) => line + (i === now.length - 1 ? lastEnding : ending));
}

export interface Reworded { text: string; before: RepoRule; after: RepoRule }

/**
 * `text` (of `file`) with the rule that says `old` (its words) saying `next`; `near`: the line it was on. Undefined when
 * no rule says that any more; throws when the new words would not read as that one rule.
 */
export function reword(file: string, text: string, old: string, next: string, near?: number): Reworded | undefined {
    const lines = text.split('\n');
    const rules = rulesIn(file, text);
    const at = rules.map(rule => ({ rule, words: wordsOf(lines, rule) })).filter(({ words }) => words?.text === old);
    const found = at.find(({ rule }) => rule.line === near) ?? (at.length === 1 ? at[0] : undefined);
    if (!found) return undefined;
    const { rule: before } = found;
    const words = found.words!;
    const result = [...lines.slice(0, words.first), ...relaid(lines, words, plain(next)), ...lines.slice(words.last + 1)].join('\n');
    const now = rulesIn(file, result);
    const index = rules.indexOf(before);
    const wanted = before.text.replace(old, () => plain(next));
    if (OPENS_A_BLOCK.test(plain(next).split(' ')[0]) || now.length !== rules.length || now.some((rule, i) => rule.text !== (i === index ? wanted : rules[i].text))) {
        throw new Error('Put in its place, that wording would not read as this one rule: keep it to plain sentences, with no list, heading, quote or line of its own.');
    }
    return { text: result, before, after: now[index] };
}
