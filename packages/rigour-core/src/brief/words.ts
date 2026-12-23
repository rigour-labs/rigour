/**
 * Words as a briefing compares them: a name split into its parts (`formatMoney` is "format" and "money"), each word
 * reduced to a rough stem so "retries", "retried" and "retry" are one. Rough on purpose: two texts are compared by
 * the same rule, so what matters is that forms of a word meet, not that the stem is a word.
 */
const PLAIN = new Set(['the', 'and', 'for', 'with', 'from', 'into', 'that', 'this', 'then', 'than', 'them', 'they', 'when', 'what', 'which', 'where', 'while', 'who', 'how', 'why', 'our', 'your', 'their', 'its', 'are', 'was', 'were', 'been', 'being', 'has', 'have', 'had', 'not', 'but', 'can', 'could', 'should', 'would', 'will', 'must', 'may', 'all', 'any', 'each', 'every', 'only', 'also', 'both', 'more', 'most', 'some', 'such', 'other', 'same', 'one', 'two', 'too', 'very', 'now', 'out', 'over', 'under', 'about', 'after', 'before', 'again', 'never', 'always', 'please', 'there', 'here', 'these', 'those', 'does', 'did', 'done', 'just', 'like', 'via', 'per', 'use', 'used', 'using', 'make', 'makes', 'made', 'need', 'needs', 'want', 'add', 'adds', 'added', 'new', 'fix', 'fixes', 'fixed', 'bug', 'change', 'changes', 'update', 'updates', 'code', 'file', 'files', 'function', 'functions', 'feat', 'chore', 'refactor', 'issue', 'issues', 'support', 'instead', 'keep', 'sure', 'let', 'see', 'say', 'says', 'way', 'its', 'you']);

/** The words of a text or a name, stemmed, each once: three letters or more, plain ones left out but for those in `keep`. */
export function stems(text: string, keep: ReadonlySet<string> = NONE): Set<string> {
    const words = text
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
        .toLowerCase()
        .split(/[^a-z0-9]+/);
    return new Set(words.filter(w => w.length > 2 && /[a-z]/.test(w) && (!PLAIN.has(w) || keep.has(w))).map(stem));
}

const NONE: ReadonlySet<string> = new Set();

function stem(word: string): string {
    let w = word;
    if (w.length > 4 && w.endsWith('ies')) w = `${w.slice(0, -3)}y`;
    else if (w.length > 4 && w.endsWith('ied')) w = `${w.slice(0, -3)}y`;
    else if (w.length > 5 && w.endsWith('ing')) w = w.slice(0, -3);
    else if (w.length > 4 && w.endsWith('ed')) w = w.slice(0, -2);
    else if (w.length > 3 && w.endsWith('s') && !/(ss|us|is)$/.test(w)) w = w.slice(0, -1);
    if (w.length > 4 && /([bdfgmnprt])\1$/.test(w)) w = w.slice(0, -1); // formatting, stopped
    return w.length > 4 && w.endsWith('e') ? w.slice(0, -1) : w; // paginate and paginating, cache and caching
}

/** Whether a name, in lower case, can hold one of the stems, told without splitting it: cheap enough to ask of every name first. */
export function mayHold(lowerCaseName: string, words: Set<string>): boolean {
    for (const word of words) if (lowerCaseName.includes(word.endsWith('y') ? word.slice(0, -1) : word)) return true; // "retry" is also the stem of "retries"
    return false;
}

/** How many of `a` are in `b`. */
export function sharedCount(a: Set<string>, b: Set<string>): number {
    let n = 0;
    for (const word of a) if (b.has(word)) n++;
    return n;
}
