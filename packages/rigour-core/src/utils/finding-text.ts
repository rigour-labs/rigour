/**
 * Finding text as a person reads it in a terminal: never cut mid-sentence. A finding's first sentence is shown whole;
 * only one longer than CLIP_AT characters is shortened, at the last word that fits, with an ellipsis.
 */
export const CLIP_AT = 160;

/** The first line's first sentence (up to its `.`, `!` or `?` before a space or the end), never one inside a code span. */
export function firstSentence(text: string): string {
    const line = text.split('\n')[0].trim();
    let code = false;
    for (let i = 0; i < line.length; i++) {
        if (line[i] === '`') code = !code;
        else if (!code && /[.!?]/.test(line[i]) && (i + 1 === line.length || /\s/.test(line[i + 1]))) return line.slice(0, i + 1);
    }
    return line;
}

/** `text` whole when it fits in `max` characters; else cut at the last word that fits, with an ellipsis. */
export function clipAtWord(text: string, max = CLIP_AT): string {
    const flat = text.replace(/\s+/g, ' ').trim();
    if (flat.length <= max) return flat;
    const room = flat.slice(0, max - 1);
    const space = room.lastIndexOf(' ');
    // One very long word (a path, a URL): cut it rather than show almost nothing.
    const cut = space > max / 2 ? room.slice(0, space) : room;
    return `${cut.replace(/[\s,;:.-]+$/, '')}…`;
}

/** A finding's message for one terminal line: its first sentence, whole unless it runs past `max`. */
export function findingSummary(text: string, max = CLIP_AT): string {
    return clipAtWord(firstSentence(text), max);
}
