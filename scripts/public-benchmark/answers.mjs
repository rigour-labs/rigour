// Reading what a CLI printed: the models it says it used, and the JSON answers to the benchmark's two questions.

/**
 * The model behind each Claude Code answer in `stdout`, or nothing for a CLI that does not say. Claude Code can use a
 * second, small model for chores of its own: the one that wrote the most is the one that answered. A context-size
 * suffix (`[1m]`) is the same model.
 */
export function modelsIn(stdout) {
    return [...new Set(stdout.split('\n').filter(line => line.includes('"modelUsage"')).flatMap(line => {
        try {
            const used = Object.entries(JSON.parse(line).modelUsage ?? {}).sort(([, x], [, y]) => (y.outputTokens ?? 0) - (x.outputTokens ?? 0));
            return used.slice(0, 1).map(([model]) => model.replace(/\[\w+\]$/, ''));
        } catch {
            return [];
        }
    }))];
}

/** A model's JSON, in a code fence or not, as the benchmark reads it; undefined when it is not JSON. */
function jsonIn(text) {
    let body = text.trim();
    if (body.startsWith('```')) body = body.split('```')[1].replace(/^json/, '').trim();
    try {
        return JSON.parse(body);
    } catch {
        return undefined;
    }
}

/** An answer to the matching question, or undefined when it does not give one. */
export function matchIn(text) {
    const parsed = jsonIn(text);
    if (!parsed || typeof parsed !== 'object' || !('match' in parsed)) return undefined;
    return { match: Boolean(parsed.match), confidence: Number(parsed.confidence) || 0, reasoning: String(parsed.reasoning ?? '') };
}

/** Groups of candidate numbers, or undefined unless every one of the `count` candidates is in exactly one group. */
export function groupsIn(text, count) {
    const groups = jsonIn(text)?.groups;
    if (!Array.isArray(groups) || !groups.every(Array.isArray)) return undefined;
    const all = groups.flat();
    const valid = all.length === count && new Set(all).size === count && all.every(i => Number.isInteger(i) && i >= 0 && i < count);
    return valid ? groups : undefined;
}
