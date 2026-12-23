/** Runs a program with a time limit and gives back all it said. Nothing is run through a shell unless asked. */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** What this machine's own shell, agent or Rigour set, which a session must not see: it would act on another repository, or as another agent. */
const NOT_OURS = /^(?:GIT_|RIGOUR_|CLAUDECODE$|CLAUDE_PROJECT_DIR$|CLAUDE_CODE_(?:ENTRYPOINT|CHILD_SESSION|SSE_PORT|SESSION)|CURSOR_AGENT$|CODEX_SANDBOX|NODE_TEST_CONTEXT$|NODE_OPTIONS$)/;

export const cleanEnv = (extra = {}) => ({ ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !NOT_OURS.test(name))), ...extra });

/** `onOut` sees the output as it comes; `inherit` gives the program this terminal. Never throws for a failed program. */
export function run(bin, args, { cwd, env = cleanEnv(), input = '', timeoutMs = 120_000, shell = false, inherit = false, onOut } = {}) {
    return new Promise(done => {
        const started = Date.now();
        const said = { out: '', err: '' };
        let timedOut = false;
        const child = spawn(bin, args, { cwd, env, shell, stdio: inherit ? 'inherit' : 'pipe', windowsHide: true, detached: !inherit && process.platform !== 'win32' });
        const timer = setTimeout(() => { timedOut = true; stop(child, inherit); }, timeoutMs);
        const end = (code, error) => {
            clearTimeout(timer);
            done({ code, out: said.out, err: error ? `${said.err}${error.message}` : said.err, timedOut, missing: error?.code === 'ENOENT', ms: Date.now() - started });
        };
        child.once('error', error => end(null, error));
        child.once('close', code => end(code));
        if (inherit) return;
        child.stdout.setEncoding('utf8').on('data', text => { said.out += text; onOut?.(text); });
        child.stderr.setEncoding('utf8').on('data', text => { said.err += text; });
        child.stdin.on('error', () => undefined); // a program that reads nothing closes it
        child.stdin.end(input);
    });
}

/** A program out of time is stopped with all it started: asked first, made to after ten seconds. */
function stop(child, inherit) {
    if (process.platform === 'win32') return spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' });
    const send = signal => { try { process.kill(inherit ? child.pid : -child.pid, signal); } catch { /* gone */ } };
    send('SIGTERM');
    setTimeout(() => send('SIGKILL'), 10_000).unref();
}

/** The same, for a step that has to work. */
export async function must(bin, args, options = {}) {
    const ran = await run(bin, args, options);
    if (ran.code !== 0) throw new Error(`${path.basename(bin)} ${args.slice(0, 6).join(' ')} failed (${ran.timedOut ? 'out of time' : ran.code}): ${(ran.err || ran.out).trim().slice(0, 1500)}`);
    return ran.out;
}

export function writeFiles(dir, files) {
    for (const [file, text] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
        fs.writeFileSync(path.join(dir, file), text);
    }
}

/** At most `size` at once, in order. */
export async function pool(size, items, work) {
    const results = [];
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
        while (next < items.length) {
            const at = next++;
            results[at] = await work(items[at], at);
        }
    }));
    return results;
}
