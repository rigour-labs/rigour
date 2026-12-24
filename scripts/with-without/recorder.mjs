/**
 * The `rigour` a session runs: the real one, with everything that goes in and comes out kept in the session's log, so a
 * stop is judged by what Rigour said and not by what an agent says it said. It also pins where Rigour keeps its state,
 * so nothing a session does reaches the person's own ~/.rigour even where an agent passes no environment on.
 */
import fs from 'node:fs';
import path from 'node:path';

const HOOKS = ['run', 'brief', 'brief-file', 'stop', 'push', 'check'];

const script = settings => `// Written by scripts/with-without: Rigour, with its answers kept in a log.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
const { env, real, log, commands } = ${JSON.stringify(settings)};
Object.assign(process.env, env);
const args = process.argv.slice(2);
const started = Date.now();
const hook = args[0] === 'hooks' && ${JSON.stringify(HOOKS)}.includes(args[1]) && !args.includes('--git');
let input = globalThis.__RIGOUR_HOOK_STDIN__;
if (input === undefined && hook) {
    try { input = fs.readFileSync(0, 'utf8'); } catch { input = ''; }
    globalThis.__RIGOUR_HOOK_STDIN__ = input;
}
const said = { out: '', err: '' };
for (const [stream, name] of [[process.stdout, 'out'], [process.stderr, 'err']]) {
    const write = stream.write.bind(stream);
    stream.write = (text, ...rest) => { said[name] += text; return write(text, ...rest); };
}
// What an agent runs itself goes to a file it may write in its sandbox; what the hooks said, to one it may not.
const keep = entry => { try { fs.appendFileSync(hook ? log : commands, entry + '\\n'); } catch { /* kept from writing: Rigour's answer still counts */ } };
process.on('exit', code => keep(JSON.stringify({ at: new Date(started).toISOString(), ms: Date.now() - started, args, input, out: said.out.slice(0, 40000), err: said.err.slice(0, 4000), code })));
process.argv[1] = real;
await import(pathToFileURL(real).href);
`;

/** Writes the package a committed launcher finds in `node_modules`, in each of `folders`. */
export function installRecorder(folders, { real, version, env, log, commands }) {
    for (const folder of folders) {
        const pkg = path.join(folder, 'node_modules', '@rigour-labs', 'cli');
        fs.mkdirSync(path.join(pkg, 'dist'), { recursive: true });
        fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: '@rigour-labs/cli', version, type: 'module' }));
        fs.writeFileSync(path.join(pkg, 'dist', 'bin.js'), script({ env, real, log, commands }));
    }
}

/** A `rigour` command for the agent's shell, in a folder that goes first on its PATH. */
export function installCommand(folder) {
    const entry = path.join(folder, 'node_modules', '@rigour-labs', 'cli', 'dist', 'bin.js');
    fs.writeFileSync(path.join(folder, 'rigour'), `#!/bin/sh\nexec "${process.execPath}" "${entry}" "$@"\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(folder, 'rigour.cmd'), `@"${process.execPath}" "${entry}" %*\r\n`);
}

/** Everything Rigour was asked and answered so far, oldest first. */
export function readLog(log) {
    if (!fs.existsSync(log)) return [];
    return fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
}
