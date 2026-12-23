// Reads a person's own clone of the benchmark. Nothing of it is copied into this repository: its data, its prompts and
// the list of tools it hides are read from the clone each time, so the question asked is the one that clone publishes.
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';

const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));

/** The clone's offline set: its pull requests, its golden comments' categories, and where its results are. */
export function readClone(dir) {
    const root = path.resolve(dir);
    const offline = [path.join(root, 'offline'), root].find(d => fs.existsSync(path.join(d, 'results', 'benchmark_data.json')));
    if (!offline) throw new Error(`${root} is not a clone of the benchmark: no offline/results/benchmark_data.json (git clone https://github.com/withmartian/code-review-benchmark)`);
    const data = readJson(path.join(offline, 'results', 'benchmark_data.json'));
    return { root, offline, commit: headOf(root), entries: Object.entries(data).map(([url, entry]) => entryOf(url, entry)), categories: goldenCategories(offline) };
}

function headOf(dir) {
    try {
        return execFileSync('git', ['-C', dir, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
        return 'unknown';
    }
}

/** One pull request: `forks` are the copies the published tools reviewed, by tool; `note` is what the benchmark says of its source. */
function entryOf(url, entry) {
    const [, owner, name, number] = /github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/.exec(url) ?? [];
    if (!number) throw new Error(`the benchmark names something other than a GitHub pull request: ${url}`);
    return {
        url, id: `${name}-${number}`, repo: entry.source_repo ?? name, title: entry.pr_title ?? '', source: `https://github.com/${owner}/${name}`, number: Number(number),
        golden: entry.golden_comments ?? [], note: entry.az_comment || undefined,
        forks: (entry.reviews ?? []).filter(r => r.pr_url).map(r => ({ tool: r.tool, url: r.pr_url })),
    };
}

/** Each golden comment's category, for evaluations written before they carried it. */
function goldenCategories(offline) {
    const dir = path.join(offline, 'golden_comments');
    const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.endsWith('.json')) : [];
    return new Map(files.flatMap(f => readJson(path.join(dir, f))).flatMap(e => e.comments ?? []).filter(c => c.comment && c.category).map(c => [c.comment, c.category]));
}

/** `count` pull requests taken in turn from each repository, so a short run is not all one project; all of them without a count. */
export function pick(entries, { repo, limit } = {}) {
    const chosen = repo ? entries.filter(e => e.repo === repo || e.source.endsWith(`/${repo}`)) : entries;
    if (chosen.length === 0) throw new Error(`no pull request of "${repo}"; the benchmark has ${[...new Set(entries.map(e => e.repo))].join(', ')}`);
    if (limit === undefined) return chosen;
    const queues = [...new Set(chosen.map(e => e.repo))].map(name => chosen.filter(e => e.repo === name));
    const inTurn = [];
    while (inTurn.length < chosen.length) for (const queue of queues) if (queue.length) inTurn.push(queue.shift());
    return inTurn.slice(0, limit);
}

/** The judge models the clone has published results for, by folder name (`<vendor>_<model>`). */
export function publishedJudges(clone) {
    const results = path.join(clone.offline, 'results');
    return fs.readdirSync(results).filter(name => fs.existsSync(path.join(results, name, 'evaluations.json'))).sort();
}

export function published(clone, judge) {
    return readJson(path.join(clone.offline, 'results', judge, 'evaluations.json'));
}

/** What the published judge was given for each pull request of a tool: the candidates its model extracted. */
export function publishedCandidates(clone, judge) {
    return readJson(path.join(clone.offline, 'results', judge, 'candidates.json'));
}

/**
 * The published folder whose judge is `model`, or undefined. A date on one side only (`-20250929`) is the same model
 * under its alias; anything else that differs is another judge.
 */
export function sameJudge(judges, model) {
    if (!model) return undefined;
    const bare = name => name.replace(/-\d{8}$/, '');
    const nameOf = judge => judge.slice(judge.indexOf('_') + 1);
    return judges.find(j => nameOf(j) === model) ?? judges.find(j => bare(nameOf(j)) === bare(model) && (nameOf(j) === bare(model) || model === bare(nameOf(j))));
}

/** The tools the benchmark leaves off its own table (superseded versions, incomplete runs), read from its scorer. */
export function hiddenTools(clone) {
    const source = pythonSource(clone, 'analysis/score_profiles.py');
    const block = /_HIDDEN_TOOLS[^{]*\{([^}]*)\}/.exec(source)?.[1] ?? '';
    const prefixes = /_HIDDEN_PREFIXES[^(]*=\s*\(([^)]*)\)/.exec(source)?.[1] ?? '';
    const names = text => [...text.matchAll(/"([^"]+)"/g)].map(m => m[1]);
    const [tools, starts] = [new Set(names(block)), names(prefixes)];
    return tool => tools.has(tool) || starts.some(start => tool.startsWith(start));
}

/**
 * The two questions the benchmark asks a model: whether a candidate is a golden comment's issue (step 3), and which
 * candidates are the same issue (step 2.5), each with its system message. Refused when the clone's code no longer has
 * them where they were: another question would give a number that looks comparable and is not.
 */
export function questions(clone) {
    const match = questionIn(clone, 'code_review_benchmark/step3_judge_comments.py', 'JUDGE_PROMPT', ['golden_comment', 'candidate']);
    const dedup = questionIn(clone, 'code_review_benchmark/step2_5_dedup_candidates.py', 'STRICT_PROMPT', ['candidates']);
    return { match, dedup };
}

function questionIn(clone, file, name, fields) {
    const source = pythonSource(clone, file);
    const template = new RegExp(`^${name} = """([\\s\\S]*?)"""`, 'm').exec(source)?.[1];
    const system = /"role": "system",\s*"content": \(?((?:\s*"[^"\n]*")+)/.exec(source)?.[1];
    if (!template || !system || !fields.every(field => template.includes(`{${field}}`))) throw new Error(`${file} in the clone no longer holds ${name} as this runner reads it; use a clone from before that change`);
    return {
        system: [...system.matchAll(/"([^"\n]*)"/g)].map(m => m[1]).join(''),
        // Python's str.format: `{field}` is filled in, `{{` and `}}` are braces.
        text: values => template.replace(/\{\{|\}\}|\{(\w+)\}/g, (all, field) => (field ? values[field] : all[0])),
    };
}

function pythonSource(clone, file) {
    return fs.readFileSync(path.join(clone.offline, file), 'utf8').replace(/\r\n/g, '\n');
}
