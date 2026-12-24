/**
 * The names with no other end on this machine, looked for in the rest of the owner's code on GitHub. Only when a person or
 * a push asks for it, never as an agent finishes: GitHub answers ten code searches a minute, so the likeliest names are
 * asked for, one search each, and an answer is kept for a day. What it searches is each repository's default branch, files
 * under 384 KB, in the repositories the account can see (GitHub's REST reference, "Search code"), which coverage() says.
 */
import fs from 'fs';
import path from 'path';
import { githubEnv, type Exec } from '../review/reviewer/exec.js';
import { ghFor } from '../review/reviewer/inputs.js';
import { redactDeep } from '../review/reviewer/redact.js';
import { localStatePath } from '../utils/local-state.js';
import { isTrial, namesOnLine, readsNames } from './names.js';
import type { Followed, OtherEnd } from './follow.js';
import { wordsOf } from './common-words.js';

/** The most searches one run makes, under GitHub's ten a minute with room for another run. */
const MAX_SEARCHES = 8;
const KEPT_MS = 24 * 60 * 60 * 1000;
const CACHE = 'names-on-github.json';

export interface GithubSearch { /** By name, where else the owner's repositories have it. */ found: Map<string, OtherEnd[]>; /** Names asked for, now or within the day. */ asked: string[]; /** Why it stopped early. */ stopped?: string }

type Cache = Record<string, { at: number; ends: OtherEnd[] }>;

export async function searchGithub(cwd: string, state: string, origin: { owner: string; repo: string }, open: Followed['open'], here: Set<string>, account: string | undefined, exec: Exec): Promise<GithubSearch | undefined> {
    const [host, owner] = origin.owner.split('/');
    if (host !== 'github.com' && host !== process.env.GH_HOST?.toLowerCase()) return undefined;
    // A line Rigour's own scanner finds a secret in gives GitHub nothing.
    const names = open.filter(o => redactDeep(o.changed.text).count === 0).filter(o => o.gone || /[.:/]/.test(o.name) || wordsOf(o.name).length > 2)
        .sort((a, b) => Number(b.gone) - Number(a.gone)).map(o => o.name).slice(0, MAX_SEARCHES);
    const search: GithubSearch = { found: new Map(), asked: [] };
    if (names.length === 0) return search;
    const file = localStatePath(state, CACHE);
    const cache = readCache(file);
    const gh = ghFor(cwd, exec, await githubEnv(cwd, account, exec));
    for (const name of names) {
        const key = `${origin.owner} ${name}`;
        if (!cache[key]) {
            const query = `"${name}" user:${owner} -repo:${owner}/${origin.repo}`;
            const run = await gh(['api', '-X', 'GET', 'search/code', '-H', 'Accept: application/vnd.github.text-match+json', '-f', `q=${query}`, '-f', 'per_page=50']);
            const ends = run.exitCode === 0 ? endsIn(run.stdout, name) : undefined;
            if (!ends) {
                search.stopped = /rate limit|HTTP 403|HTTP 429/i.test(run.stderr) ? "GitHub's limit of ten code searches a minute was reached" : 'GitHub could not be searched';
                break;
            }
            cache[key] = { at: Date.now(), ends };
        }
        search.asked.push(name);
        const elsewhere = cache[key].ends.filter(end => !here.has(end.repo));
        if (elsewhere.length) search.found.set(name, elsewhere);
    }
    writeCache(file, cache);
    return search;
}

/** The places in an answer that hold exactly this name in code: GitHub's search ignores case and joins what a name does not. */
function endsIn(json: string, name: string): OtherEnd[] | undefined {
    try {
        const answer = JSON.parse(json);
        const ends = new Map<string, OtherEnd>();
        for (const item of answer.items) {
            const repo = String(item.repository.name);
            if (ends.has(repo) || !readsNames(item.path) || isTrial(item.path)) continue;
            const lines = (item.text_matches ?? []).flatMap((m: any) => String(m.fragment ?? '').split('\n'));
            const line = lines.find((text: string) => namesOnLine(item.path, text).some(n => n.name === name && n.sure));
            if (line !== undefined) ends.set(repo, { repo, file: String(item.path), text: redactDeep(line.trim()).value.slice(0, 160) });
        }
        return [...ends.values()];
    } catch {
        return undefined;
    }
}

function readCache(file: string): Cache {
    try {
        const kept: Cache = JSON.parse(fs.readFileSync(file, 'utf8'));
        return Object.fromEntries(Object.entries(kept).filter(([, entry]) => Date.now() - entry.at < KEPT_MS));
    } catch {
        return {};
    }
}

function writeCache(file: string, cache: Cache): void {
    try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(cache), { mode: 0o600 });
    } catch {
        // unwritten, the next run asks again
    }
}
