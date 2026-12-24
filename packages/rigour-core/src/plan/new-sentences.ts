/**
 * The sentences a change shows people: text on a screen, a label, a message a command prints, a translation, a line
 * of the documentation. Listed for a person to read in one place, never judged: whether one is true is theirs to say.
 */
import type { PlanDiff } from './plan-diff.js';
import { followsCode } from './plan-guard.js';

export interface Sentence { file: string; line: number; text: string }

const CODE = /\.(?:[cm]?[jt]sx?|svelte|vue|py|rb|php|go|java|kt|swift|rs|cs)$/;
const MARKUP = /\.(?:[jt]sx|svelte|vue|html?|erb|jinja2?|hbs|ejs|blade\.php)$/;
const PROSE = /\.(?:mdx?|rst|txt|adoc)$/;
const CATALOGUE = /(?:^|\/)(?:locales?|i18n|lang|languages|translations?|messages)\/.*\.(?:json|ya?ml|po|properties)$/i;
/** Names whose value a person reads, however short it is. */
const SHOWN = /\b(?:label|title|message|text|description|placeholder|hint|heading|caption|tooltip|help|summary|alt|aria-label|subject|body)\s*[=:]\s*\{?\s*$/i;
const NOT_SHOWN = /^\s*(?:import\b|export\b.*\bfrom\b|from\b|\/\/|\/?\*|#|describe\(|it\(|test\()|\brequire\(/;
const STRING = /(["'`])((?:\\.|(?!\1)[^\\])*)\1/g;
const MAX_TEXT = 200;

const words = (text: string): number => (text.replace(/\$\{[^}]*\}|\{\w*\}|%[sd]/g, ' ').match(/[\p{L}][\p{L}'’-]*/gu) ?? []).length;
/** Text and not a class list, a query, a path or a pattern. */
const reads = (text: string): boolean => /\p{L}{2,}/u.test(text) && !/[<>{}\\]\s*$|^[\w-]+(?:\s+[\w:/[\]-]*[-:/[\]][\w:/[\].-]*)+$|^\s*(?:SELECT|INSERT|UPDATE|DELETE|CREATE|WITH)\b/.test(text) && !/^[\w./:@#*-]+$/.test(text);

function inCode(text: string, markup: boolean): string[] {
    if (NOT_SHOWN.test(text)) return [];
    const strings = [...text.matchAll(STRING)].filter(m => {
        const shown = SHOWN.test(text.slice(0, m.index));
        return shown ? /\p{L}{2,}/u.test(m[2]) && !/^[a-z]+(?:[-_.][a-z]+)+$/.test(m[2]) : words(m[2]) >= 3 && reads(m[2]);
    }).map(m => m[2]);
    const onScreen = markup ? [...text.matchAll(/>([^<>{}]+)</g)].map(m => m[1]).filter(t => /\p{L}{2,}/u.test(t) && !/[=;()&|]/.test(t)) : [];
    const alone = markup && !strings.length && !onScreen.length && /^\s*\p{Lu}[^<>{};=()]*\p{L}[^<>{};=()]*$/u.test(text) && words(text) >= 2 ? [text] : [];
    return [...strings, ...onScreen, ...alone];
}

function sentencesIn(file: string, text: string): string[] {
    if (CATALOGUE.test(file)) {
        const value = /^\s*["']?[\w.\-]+["']?\s*[:=]\s*(.+?),?\s*$/.exec(text)?.[1]?.replace(/^["']|["']$/g, '');
        return value && /\p{L}{2,}/u.test(value) && value !== '{' ? [value] : [];
    }
    if (PROSE.test(file)) return words(text) >= 3 && !/^\s*(?:```|<!--|\|[\s:|-]+\|?\s*$)/.test(text) ? [text.replace(/^\s*(?:[-*+>]|\d+\.|#+)\s+/, '')] : [];
    return CODE.test(file) || MARKUP.test(file) ? inCode(text, MARKUP.test(file)) : [];
}

export function newSentences(top: string, diff: PlanDiff): Sentence[] {
    const removed = Object.values(diff.removed).flat().join('\n');
    const seen = new Set<string>();
    return diff.added.filter(at => !followsCode(top, at.file)).flatMap(at => sentencesIn(at.file, at.text)
        .map(text => text.replace(/\s+/g, ' ').trim())
        .filter(text => text && !removed.includes(text) && !seen.has(text) && seen.add(text))
        .map(text => ({ file: at.file, line: at.line, text: text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text })));
}
