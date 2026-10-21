/** Which files the write contract reads. */
export const SOURCE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
/** A file worth parsing: it has a supabase-js write or SQL that inserts. */
export const CANDIDATE = /\.(insert|upsert)\(|insert\s+into\s/i;
/** Files never judged (tests, build output, migrations), for a path named directly. */
export const SKIPPED = /(^|\/)(node_modules|dist|build|__tests__|migrations|seeds)\/|\.(test|spec)\.|\.d\.ts$/;
