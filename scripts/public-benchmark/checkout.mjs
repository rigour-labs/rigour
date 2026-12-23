// The code each pull request's published reviews were made on, with nothing from later. The benchmark's data names the
// copies (forks) every tool reviewed: a copy's default branch is the base the pull request was opened against, and its
// `refs/pull/1/head` is the reviewed head. Both are read with git alone, so there is no GitHub token and no rate limit.
//
// The review then runs on two snapshots: the files where the branch left its base, and the files at the head, as one
// commit on the other. No other commit exists there, so no later fix, review or message can be read, and the change is
// exactly the diff GitHub showed (base...head).
import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { promisify } from 'util';

const run = promisify(execFile);
const GIT_TIMEOUT_MS = 15 * 60_000;
/** Fixed author and dates: the same snapshots have the same commit ids on every machine. */
const FIXED = Object.fromEntries(['AUTHOR', 'COMMITTER'].flatMap(who => [[`GIT_${who}_NAME`, 'benchmark'], [`GIT_${who}_EMAIL`, 'benchmark@example.com'], [`GIT_${who}_DATE`, '2020-01-01T00:00:00Z']]));

async function git(cwd, args, env = {}) {
    const { stdout } = await run('git', args, { cwd, timeout: GIT_TIMEOUT_MS, maxBuffer: 256 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...env } });
    return stdout.trim();
}

/** What git says of a repository that is not there (GitHub asks for a sign-in, which is never given): asking again is no use. */
const GONE = /not found|could not read Username|does not appear to be a git repository|not our ref/i;

/** A network command, tried three times: a dropped connection must not cost a pull request its score. */
async function network(cwd, args) {
    for (let attempt = 1; ; attempt++) {
        try {
            return await git(cwd, args);
        } catch (error) {
            const said = String(error.stderr || error.message).trim();
            if (attempt === 3 || GONE.test(said)) throw new Error(`git ${args[0]} failed: ${said.split('\n')[0]}`);
            await new Promise(resolve => setTimeout(resolve, 1000 * attempt));
        }
    }
}

async function refsOf(cwd, url, number) {
    const lines = (await network(cwd, ['ls-remote', url, 'HEAD', `refs/pull/${number}/head`])).split('\n').map(line => line.split('\t'));
    const at = ref => lines.find(([, name]) => name === ref)?.[0];
    return { base: at('HEAD'), head: at(`refs/pull/${number}/head`) };
}

const repositoryOf = url => url.replace(/\/pull\/\d+\/?$/, '');
const numberOf = url => Number(/\/pull\/(\d+)/.exec(url)?.[1] ?? 1);

/**
 * Which copy to read, and its base and head: the first copy that still answers. Its head must be the head of the pull
 * request the golden comments name; when it is not, or neither can be read, the reason is returned and nothing guessed.
 */
async function resolveRefs(cwd, entry, prefer) {
    const forks = [...entry.forks].sort((a, b) => Number(b.tool === prefer) - Number(a.tool === prefer)).slice(0, 4);
    const golden = await refsOf(cwd, entry.source, entry.number).catch(() => ({}));
    const tried = [];
    for (const fork of forks) {
        const refs = await refsOf(cwd, repositoryOf(fork.url), numberOf(fork.url)).catch(error => ({ error: error.message }));
        if (!refs.base || !refs.head) {
            tried.push(`${fork.tool}'s copy: ${refs.error ?? 'no pull request in it'}`);
            continue;
        }
        if (golden.head && golden.head !== refs.head) return { why: `the pull request is at ${golden.head.slice(0, 9)}, and ${fork.tool} reviewed ${refs.head.slice(0, 9)}: which one the golden comments are about is not known` };
        return { from: repositoryOf(fork.url), reviewedBy: fork.tool, base: refs.base, head: refs.head, confirmed: !!golden.head };
    }
    return { why: `the reviewed commit could not be found (${tried.join('; ') || 'the benchmark names no copy of it'})` };
}

/**
 * Where the branch left its base, from commits alone (no files): a few of them first, more only when needed. A commit
 * the fetch cut the history at could hide a nearer common ancestor, so the answer counts only when every such commit is
 * behind it.
 */
async function mergeBase({ from, base, head }) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rigour-benchmark-history-'));
    try {
        await git(dir, ['init', '-q', '--bare']);
        for (const depth of [64, 1024, 16_384, 2_147_483_647]) {
            await network(dir, ['fetch', '-q', '--no-tags', '--filter=tree:0', `--depth=${depth}`, from, base, head]);
            const found = (await git(dir, ['merge-base', '--all', base, head]).catch(() => '')).split('\n').filter(Boolean);
            if (found.length === 0) continue;
            const newer = new Set((await git(dir, ['rev-list', base, head, '--not', ...found])).split('\n'));
            const shallow = path.join(dir, 'shallow');
            const cut = fs.existsSync(shallow) ? fs.readFileSync(shallow, 'utf8').split('\n').filter(Boolean) : [];
            // Two bases (a criss-cross merge): GitHub and `git diff base...head` both take the first.
            if (!cut.some(sha => newer.has(sha))) return found[0];
        }
        throw new Error('the base and the head share no commit');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
}

/** The bare repository under the work folder that holds every pull request's two snapshots. */
function snapshotsDir(work) {
    return path.join(work, 'snapshots.git');
}

/**
 * The two snapshot commits of a pull request, made once and read from `checkouts.json` afterwards: `{ base, head, … }`,
 * or `{ why }` when the reviewed code could not be established. A failed network read is not kept, so the next run tries it again.
 */
export async function checkout(work, entry, prefer = 'coderabbit') {
    const record = path.join(work, 'checkouts.json');
    const known = fs.existsSync(record) ? JSON.parse(fs.readFileSync(record, 'utf8')) : {};
    if (known[entry.id]?.head) return known[entry.id];
    const dir = snapshotsDir(work);
    if (!fs.existsSync(path.join(dir, 'HEAD'))) {
        fs.mkdirSync(dir, { recursive: true });
        await git(dir, ['init', '-q', '--bare']);
    }
    try {
        const refs = await resolveRefs(dir, entry, prefer);
        if (refs.why) return refs;
        const left = await mergeBase(refs);
        await network(dir, ['fetch', '-q', '--no-tags', '--depth=1', refs.from, left, refs.head]);
        const base = await git(dir, ['commit-tree', `${left}^{tree}`, '-m', 'the base'], FIXED);
        const head = await git(dir, ['commit-tree', `${refs.head}^{tree}`, '-p', base, '-m', 'the change under review'], FIXED);
        await git(dir, ['update-ref', `refs/benchmark/${entry.id}`, head]);
        const files = (await git(dir, ['diff', '--name-only', base, head])).split('\n').filter(Boolean).length;
        const made = { base, head, files, from: refs.from, reviewedBy: refs.reviewedBy, originalBase: left, originalHead: refs.head, confirmed: refs.confirmed };
        fs.writeFileSync(record, JSON.stringify({ ...known, [entry.id]: made }, null, 2));
        return made;
    } catch (error) {
        return { why: `the reviewed code could not be fetched: ${error.message}` };
    }
}

/**
 * The repository one run reviews in: the snapshots' objects and nothing else of theirs, so each run has its own
 * checkout, verdicts and spending caps, and what one run learned about cost never steers another.
 */
export async function runRepository(work, runDir) {
    const dir = path.join(runDir, 'repo');
    if (!fs.existsSync(path.join(dir, '.git', 'objects', 'info', 'alternates'))) {
        fs.mkdirSync(dir, { recursive: true });
        await git(dir, ['init', '-q']);
        fs.mkdirSync(path.join(dir, '.git', 'objects', 'info'), { recursive: true });
        fs.writeFileSync(path.join(dir, '.git', 'objects', 'info', 'alternates'), `${path.join(snapshotsDir(work), 'objects').split(path.sep).join('/')}\n`);
    }
    return dir;
}
