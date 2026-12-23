// A made-up benchmark for the tests: a clone folder in the benchmark's own layout, and the "GitHub" its pull requests
// live on, as bare repositories git is pointed at instead of github.com. Nothing here is the benchmark's data.
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const env = { ...process.env, ...Object.fromEntries(['AUTHOR', 'COMMITTER'].flatMap(who => [[`GIT_${who}_NAME`, 'dev-a'], [`GIT_${who}_EMAIL`, 'dev-a@example.com'], [`GIT_${who}_DATE`, '2026-01-01T00:00:00Z']])) };
const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function commit(dir, files, message) {
    for (const [file, text] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
        fs.writeFileSync(path.join(dir, file), text);
    }
    git(dir, 'add', '-A');
    git(dir, '-c', 'commit.gpgsign=false', 'commit', '-qm', message);
    return git(dir, 'rev-parse', 'HEAD');
}

/** A repository on the made-up GitHub, with `main` at `base` and the pull request's head at `head`. */
function publish(github, slug, source, { base, head, number = 1 }) {
    const dir = path.join(github, `${slug}.git`);
    fs.mkdirSync(dir, { recursive: true });
    git(dir, 'init', '-q', '--bare', '-b', 'main');
    for (const setting of ['uploadpack.allowFilter', 'uploadpack.allowAnySHA1InWant']) git(dir, 'config', setting, 'true');
    git(dir, 'fetch', '-q', source, `${base}:refs/heads/main`, `${head}:refs/pull/${number}/head`);
}

const STEP3 = 'JUDGE_PROMPT = """Same problem?\nGolden: {golden_comment}\nCandidate: {candidate}\nAnswer {{"match": true}}"""\n\nmessages = [\n    {\n        "role": "system",\n        "content": "You match comments.",\n    },\n]\n';
const STEP25 = 'STRICT_PROMPT = """Which are the same?\n{candidates}\nAnswer {{"groups": [[0]]}}"""\n\nmessages = [{"role": "system",\n    "content": (\n        "You group comments. "\n        "Answer in JSON."\n    ),\n}]\n';
const SCORER = '_HIDDEN_TOOLS: frozenset[str] = frozenset({\n    "oldtool",\n})\n_HIDDEN_PREFIXES: tuple[str, ...] = ("trial-",)\n';
const JOB = 'export function job() {\n    return 1;\n}\n';

/** One published evaluation: `found` and `missed` are golden comments, `wrong` the number of unmatched candidates. */
const evaluation = (found, missed, wrong) => ({
    skipped: false, tp: found.length, fp: wrong, fn: missed.length, total_candidates: found.length + wrong, total_golden: found.length + missed.length, errors_count: 0,
    true_positives: found.map(golden_comment => ({ golden_comment })), false_negatives: missed.map(golden_comment => ({ golden_comment })), false_positives: Array.from({ length: wrong }, (_, i) => ({ candidate: `wrong ${i}` })),
});

/**
 * Four pull requests: two whose reviewed code can be found (shop#1, whose main branch moved on afterwards, and blog#4),
 * one whose copy holds another head than the original (blog#2), and one no copy exists of (shop#3).
 */
export function makeBenchmark() {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'public-benchmark-')));
    const [github, clone, source] = ['github', 'clone', 'source'].map(name => path.join(root, name));
    fs.mkdirSync(source);
    git(source, 'init', '-q', '-b', 'main');
    commit(source, { 'a.ts': 'export const a = 1;\n' }, 'the first commit');
    const left = commit(source, { 'b.ts': 'export const b = 1;\n' }, 'where the branch leaves main');
    git(source, 'checkout', '-qb', 'feature');
    commit(source, { 'src/job.ts': JOB }, 'a job');
    const head = commit(source, { 'src/note.ts': 'export const note = 1;\n' }, 'a note');
    git(source, 'checkout', '-q', 'main');
    const later = commit(source, { 'later-fix.ts': 'export const fixed = true;\n' }, 'the fix that came later');

    publish(github, 'example-org/shop', source, { base: later, head });
    publish(github, 'copies/shop__coderabbit__PR1', source, { base: later, head });
    publish(github, 'example-org/blog', source, { base: left, head, number: 2 });
    publish(github, 'copies/blog__coderabbit__PR2', source, { base: left, head: later });
    git(path.join(github, 'example-org/blog.git'), 'update-ref', 'refs/pull/4/head', head);
    publish(github, 'copies/blog__coderabbit__PR4', source, { base: left, head });

    const golden = {
        'https://github.com/example-org/shop/pull/1': [{ comment: 'the job never locks', category: 'concurrency', severity: 'High' }, { comment: 'the job is badly named', category: 'style', severity: 'Low' }],
        'https://github.com/example-org/blog/pull/2': [{ comment: 'unused', category: 'bug', severity: 'Low' }],
        'https://github.com/example-org/shop/pull/3': [{ comment: 'nowhere', category: 'bug', severity: 'Low' }],
        'https://github.com/example-org/blog/pull/4': [{ comment: 'the job returns too early', category: 'bug', severity: 'High' }],
    };
    const [shop, , , blog] = Object.keys(golden);
    const write = (file, value) => {
        fs.mkdirSync(path.dirname(path.join(clone, 'offline', file)), { recursive: true });
        fs.writeFileSync(path.join(clone, 'offline', file), typeof value === 'string' ? value : JSON.stringify(value));
    };
    const copy = url => `https://github.com/copies/${/example-org\/(\w+)/.exec(url)[1]}__coderabbit__PR${url.split('/').at(-1)}/pull/1`;
    write('results/benchmark_data.json', Object.fromEntries(Object.entries(golden).map(([url, comments], i) => [url, {
        pr_title: `pull request ${i}`, source_repo: /example-org\/(\w+)/.exec(url)[1], golden_comments: comments, az_comment: i === 2 ? 'reviewed commit is not in the repo' : null,
        reviews: [{ tool: 'coderabbit', pr_url: copy(url), review_comments: [] }],
    }])));
    write('golden_comments/all.json', Object.entries(golden).map(([url, comments]) => ({ url, comments })));
    for (const [judge, wrong] of [['anthropic_judge-one', 1], ['openai_judge-two', 3]]) {
        write(`results/${judge}/evaluations.json`, {
            [shop]: { coderabbit: evaluation(['the job never locks'], ['the job is badly named'], wrong), oldtool: evaluation([], ['the job never locks', 'the job is badly named'], 0), short: evaluation(['the job is badly named'], [], 0) },
            [blog]: { coderabbit: evaluation([], ['the job returns too early'], wrong) },
        });
        write(`results/${judge}/candidates.json`, { [shop]: { coderabbit: [{ text: 'no lock is taken' }, { text: 'rename this' }] }, [blog]: { coderabbit: [] } });
    }
    write('code_review_benchmark/step3_judge_comments.py', STEP3);
    write('code_review_benchmark/step2_5_dedup_candidates.py', STEP25);
    write('analysis/score_profiles.py', SCORER);
    return {
        root, clone, shop, blog, head, left,
        /** Points every git started with it at the made-up GitHub. */
        env: { GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: `url.file://${github}/.insteadOf`, GIT_CONFIG_VALUE_0: 'https://github.com/', GIT_CONFIG_KEY_1: 'gc.auto', GIT_CONFIG_VALUE_1: '0' },
        remove: () => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }),
    };
}
