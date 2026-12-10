/**
 * The environment the typed checks' worker gets (bounded.ts): only what node needs to start, find its modules and a
 * temporary folder, never the caller's tokens or keys. The worker reads the reviewed checkout; it has no use for them.
 * Of node's own variables only NODE_OPTIONS, NODE_PATH and NODE_ENV: NODE_AUTH_TOKEN and the like are credentials.
 */
const WORKER_ENV = /^(PATH|Path|HOME|USERPROFILE|NODE_OPTIONS|NODE_PATH|NODE_ENV|TMP|TMPDIR|TEMP|SystemRoot|SYSTEMROOT|windir)$/;

/** `env` cut to the variables the worker may have. */
export function workerEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
    return Object.fromEntries(Object.entries(env).filter(([name]) => WORKER_ENV.test(name)));
}
