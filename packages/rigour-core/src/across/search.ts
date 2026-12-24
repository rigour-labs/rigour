/** Where a repository has some names, in a commit or in the files on disk: exact, and only reading. */
import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { StringDecoder } from 'string_decoder';
import { gitCommandLine, gitEnvironment } from '../review/reviewer/api-judge-git.js';
import { isGeneratedSource } from '../review/generated-files.js';
import { isTrial, NAME_FILES, namesOnLine, readsNames, type NameOnLine } from './names.js';

/** One place a name stands in a repository's code. */
export interface End { file: string; line: number; text: string; sure: boolean; as?: NameOnLine['as']; /** In a test, an example or a demo. */ trial: boolean }

/** Where to look: a checkout, and the commit to read there (its files as they are on disk when absent). */
export interface Place { dir: string; ref?: string }

/** With more names than this git's own search slows with each one: the files are read here instead, once for all of them. */
const GREP_NAMES = 40;
/** A file larger than this holds data. */
const MAX_FILE = 2 * 1024 * 1024;
/** The most places of a name kept from one file. */
const MAX_IN_FILE = 20;
const FILES = NAME_FILES.map(ext => `*.${ext}`);

/** Every place in code each name stands; undefined when git could not say in time. A name found nowhere has no entry. */
export async function endsOf(place: Place, names: string[], timeoutMs: number): Promise<Map<string, End[]> | undefined> {
    const found = new Map<string, End[]>();
    if (names.length === 0) return found;
    const wanted = new Set(names);
    const until = Date.now() + timeoutMs;
    const take = (file: string, line: number, text: string) => {
        for (const { name, sure, as } of namesOnLine(file, text)) {
            if (!wanted.has(name)) continue;
            const ends = found.get(name) ?? [];
            if (ends.length >= MAX_IN_FILE && ends[ends.length - MAX_IN_FILE].file === file) continue;
            ends.push({ file, line, text: text.trim().slice(0, 500), sure, ...(as ? { as } : {}), trial: isTrial(file) });
            found.set(name, ends);
        }
    };
    const reads = (file: string) => readsNames(file) && !isGeneratedSource(file, '');
    if (names.length > GREP_NAMES) return await scan(place, names, until, reads, take) ? found : undefined;
    const args = ['grep', '-z', '-n', '-I', '-F', '-w', '--no-color', '--full-name', '-f', '-', ...(place.ref ? [place.ref] : ['--untracked']), '--', ...FILES];
    let rest = '';
    const decoder = new StringDecoder('utf8');
    const row = (text: string) => {
        const [where, line, ...said] = text.split('\0');
        const file = place.ref ? where.slice(place.ref.length + 1) : where;
        if (said.length && reads(file)) take(file, Number(line), said.join('\0'));
    };
    const done = await git(place.dir, args, `${names.join('\n')}\n`, until, chunk => {
        const rows = (rest + decoder.write(chunk)).split('\n');
        rest = rows.pop()!;
        rows.forEach(row);
    }, [0, 1]);
    if (rest) row(rest);
    return done ? found : undefined;
}

/** The same by reading each file whole: a name can only be on a line that has its longest word. False when out of time. */
async function scan(place: Place, names: string[], until: number, reads: (file: string) => boolean, take: (file: string, line: number, text: string) => void): Promise<boolean> {
    const words = new Set(names.map(name => name.match(/\w+/g)!.sort((a, b) => b.length - a.length)[0]));
    const look = (file: string, text: string) => {
        if (text.includes('\0')) return; // not text
        let line = 1, counted = 0;
        const word = /\w+/g;
        for (let m = word.exec(text); m; m = word.exec(text)) {
            if (!words.has(m[0])) continue;
            const start = text.lastIndexOf('\n', m.index) + 1;
            const end = text.indexOf('\n', m.index) < 0 ? text.length : text.indexOf('\n', m.index);
            for (let at = text.indexOf('\n', counted); at >= 0 && at < start; at = text.indexOf('\n', at + 1)) {
                line++;
                counted = at + 1;
            }
            take(file, line, text.slice(start, end).replace(/\r$/, ''));
            word.lastIndex = end;
        }
    };
    const list: Buffer[] = [];
    const args = place.ref ? ['ls-tree', '-r', '-z', '--full-tree', place.ref] : ['ls-files', '-z', '-co', '--exclude-standard', '--', ...FILES];
    if (!await git(place.dir, args, '', until, chunk => list.push(chunk))) return false;
    const listed = Buffer.concat(list).toString('utf8').split('\0').filter(Boolean);
    if (!place.ref) {
        for (const file of new Set(listed)) {
            if (!reads(file)) continue;
            if (Date.now() > until) return false;
            const text = onDisk(path.join(place.dir, file));
            if (text !== undefined) look(file, text);
        }
        return true;
    }
    const blobs = listed.map(entry => /^\d+ blob (\w+)\t([^]*)$/.exec(entry)).filter(m => m !== null && reads(m[2])).map(m => ({ id: m![1], file: m![2] }));
    // `<id> blob <size>`, the content and a line's end, in the order asked for.
    let held: Buffer[] = [], size = 0, need = 0, at = 0;
    return git(place.dir, ['cat-file', '--batch', '--buffer'], blobs.map(b => `${b.id}\n`).join(''), until, chunk => {
        held.push(chunk);
        size += chunk.length;
        if (size < need) return;
        let buffer = Buffer.concat(held);
        for (let head = buffer.indexOf(10); head >= 0 && at < blobs.length; head = buffer.indexOf(10)) {
            const length = Number(/ blob (\d+)$/.exec(buffer.toString('latin1', 0, head))?.[1] ?? -1);
            need = head + 1 + (length < 0 ? 0 : length + 1);
            if (buffer.length < need) break;
            if (length >= 0 && length <= MAX_FILE) look(blobs[at].file, buffer.toString('utf8', head + 1, head + 1 + length));
            at++;
            buffer = buffer.subarray(need);
            need = 0;
        }
        held = [buffer];
        size = buffer.length;
    });
}

function onDisk(file: string): string | undefined {
    try {
        const stat = fs.lstatSync(file);
        return stat.isFile() && stat.size <= MAX_FILE ? fs.readFileSync(file, 'utf8') : undefined;
    } catch {
        return undefined; // taken away since git listed it
    }
}

/** Runs git, handing over what it prints as it comes; whether it ended well, in time. */
function git(cwd: string, args: string[], input: string, until: number, read: (chunk: Buffer) => void, well = [0]): Promise<boolean> {
    return new Promise(resolve => {
        const child = spawn('git', gitCommandLine(args), { cwd, env: gitEnvironment(), stdio: ['pipe', 'pipe', 'ignore'] });
        let ended = false;
        const end = (ok: boolean) => {
            if (ended) return;
            ended = true;
            clearTimeout(timer);
            child.kill('SIGKILL');
            resolve(ok);
        };
        const timer = setTimeout(() => end(false), Math.max(0, until - Date.now()));
        child.stdout.on('data', (chunk: Buffer) => {
            if (ended) return;
            if (Date.now() > until) end(false);
            else read(chunk);
        });
        child.on('error', () => end(false));
        child.on('close', code => end(well.includes(code ?? -1)));
        child.stdin.on('error', () => undefined); // git may stop reading early
        child.stdin.end(input);
    });
}
