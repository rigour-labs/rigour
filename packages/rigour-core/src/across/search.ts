/** Where a repository has some names, by git's own search of a commit or of the files on disk: exact, and only reading. */
import { spawn } from 'child_process';
import { gitCommandLine, gitEnvironment } from '../review/reviewer/api-judge-git.js';
import { isGeneratedSource } from '../review/generated-files.js';
import { isSecretFile } from '../utils/secret-files.js';
import { isTrial, NAME_FILES, namesOnLine, readsNames } from './names.js';

/** One place a name stands in a repository's code. */
export interface End { file: string; line: number; text: string; sure: boolean; /** In a test, an example or a demo. */ trial: boolean }

/** Where to look: a checkout, and the commit to read there (its files as they are on disk when absent). */
export interface Place { dir: string; ref?: string }

/** The most of a search that is read: past it the names are too common to be a contract. */
const MAX_BYTES = 48 * 1024 * 1024;

/** Every place in code each name stands; undefined when git could not say in time. A name found nowhere has no entry. */
export async function endsOf(place: Place, names: string[], timeoutMs: number): Promise<Map<string, End[]> | undefined> {
    const found = new Map<string, End[]>();
    if (names.length === 0) return found;
    const args = ['grep', '-z', '-n', '-I', '-F', '-w', '--no-color', '--full-name', '-f', '-', ...(place.ref ? [place.ref] : ['--untracked']), '--', ...NAME_FILES.map(ext => `*.${ext}`)];
    const output = await grep(place.dir, args, `${names.join('\n')}\n`, timeoutMs);
    if (output === undefined) return undefined;
    const wanted = new Set(names);
    for (const row of output.split('\n')) {
        const [where, line, ...rest] = row.split('\0');
        if (!rest.length) continue;
        const file = place.ref ? where.slice(place.ref.length + 1) : where;
        const text = rest.join('\0');
        if (!readsNames(file) || isGeneratedSource(file, '') || isSecretFile(file)) continue;
        for (const { name, sure } of namesOnLine(file, text)) {
            if (!wanted.has(name)) continue;
            const ends = found.get(name) ?? [];
            ends.push({ file, line: Number(line), text: text.trim(), sure, trial: isTrial(file) });
            found.set(name, ends);
        }
    }
    return found;
}

/** What `git grep` prints ('' when it finds nothing); undefined when it failed, said too much or ran out of time. */
function grep(cwd: string, args: string[], input: string, timeoutMs: number): Promise<string | undefined> {
    return new Promise(resolve => {
        const child = spawn('git', gitCommandLine(args), { cwd, env: gitEnvironment(), stdio: ['pipe', 'pipe', 'ignore'] });
        const chunks: Buffer[] = [];
        let size = 0;
        const end = (output: string | undefined) => {
            clearTimeout(timer);
            child.kill('SIGKILL');
            resolve(output);
        };
        const timer = setTimeout(() => end(undefined), timeoutMs);
        child.stdout.on('data', (chunk: Buffer) => {
            chunks.push(chunk);
            if ((size += chunk.length) > MAX_BYTES) end(undefined);
        });
        child.on('error', () => end(undefined));
        child.on('close', code => end(code === 0 || code === 1 ? Buffer.concat(chunks).toString('utf8') : undefined));
        child.stdin.on('error', () => undefined); // git may stop reading early
        child.stdin.end(input);
    });
}
