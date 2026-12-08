/** Which files the write contract reads. */
export const SOURCE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
/**
 * A file worth parsing: it may have a supabase-js write (`.insert(`, `.insert <Row>(`, `. /* c *\/ upsert(`, across
 * lines) or SQL that inserts. It over-approximates what the check reads: never a write it would judge left out.
 */
export const CANDIDATE = /\.\s*(?:\/\*[\s\S]*?\*\/\s*)?(?:insert|upsert)\s*[(<]|insert\s+into\b/i;
/**
 * The same for `git grep -i -E`, which reads a line at a time: a superset on each line of anything CANDIDATE matches
 * across lines (`.insert` ending a line, `insert(` starting one, `insert` ending one before `into`).
 */
export const CANDIDATE_LINE = String.raw`\.[[:space:]]*(/\*.*\*/[[:space:]]*)?(insert|upsert)([^[:alnum:]_$]|$)|^[[:space:]]*(/\*.*\*/[[:space:]]*)?(insert|upsert)[[:space:]]*[(<]|insert[[:space:]]+into|insert[[:space:]]*$`;
/** Files never judged (tests, build output, migrations), for a path named directly. */
export const SKIPPED = /(^|\/)(node_modules|dist|build|__tests__|migrations|seeds)\/|\.(test|spec)\.|\.d\.ts$/;
