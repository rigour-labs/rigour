/**
 * The environment the typed checks' worker gets (bounded.ts): only what node needs to start and find a temporary
 * folder, never the caller's tokens or keys. The worker reads the reviewed checkout; it has no use for them.
 */
const WORKER_ENV = /^(PATH|Path|HOME|USERPROFILE|NODE_.*|TMP|TMPDIR|TEMP|SystemRoot|SYSTEMROOT|windir)$/;

/** `env` cut to the variables the worker may have. */
export function workerEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
    return Object.fromEntries(Object.entries(env).filter(([name]) => WORKER_ENV.test(name)));
}
