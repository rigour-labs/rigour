// Rigour's findings in the files the benchmark's own steps 2.5 and 3 read, in a folder of their own: the clone is
// never written to. Its pipeline then judges them with its own code, judge models and API key.
import fs from 'fs';
import path from 'path';
import { publishedJudges } from './clone.mjs';
import { blocks } from './findings.mjs';

/** The rows a run is scored under: everything Rigour shows, and only what would stop a push. */
export const ROWS = [['rigour', () => true], ['rigour-blocking', blocks]];

const write = (file, value) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(value, null, 2));
};

/** Writes `results/benchmark_data.json` (the reviewed pull requests, Rigour's reviews only) and a candidates.json for each published judge model. */
export function writePipeline(clone, runDir, reviews) {
    const dir = path.join(runDir, 'pipeline');
    const done = new Map(reviews.map(r => [r.url, r]));
    const entries = clone.entries.filter(e => done.has(e.url));
    const rows = (e, make) => ROWS.map(([tool, counts]) => make(tool, done.get(e.url).findings.filter(counts)));
    write(path.join(dir, 'results', 'benchmark_data.json'), Object.fromEntries(entries.map(e => [e.url, {
        pr_title: e.title, source_repo: e.repo, golden_comments: e.golden,
        reviews: rows(e, (tool, findings) => ({ tool, repo_name: e.id, pr_url: e.url, review_comments: findings.map(f => ({ path: f.path, line: f.line, body: f.text, created_at: done.get(e.url).at })) })),
    }])));
    // Each finding is one issue already, so it is its own candidate: the benchmark's extraction step has nothing to split.
    const candidates = Object.fromEntries(entries.map(e => [e.url, Object.fromEntries(rows(e, (tool, findings) => [tool, findings.map(f => ({ text: f.text, path: f.path, line: f.line, source: 'rigour' }))]))]));
    for (const judge of publishedJudges(clone)) write(path.join(dir, 'results', judge, 'candidates.json'), candidates);
    return dir;
}

/** The commands that judge the folder with the benchmark's own code, for the person to run with their key. */
export function pipelineCommands(clone, dir, judge) {
    const run = step => `PYTHONPATH=${clone.offline} uv run --project ${clone.offline} python -m code_review_benchmark.${step} --tool rigour`;
    return [`cd ${dir}`, 'export MARTIAN_API_KEY=... MARTIAN_BASE_URL=...   # the benchmark README says which endpoints it takes', `export MARTIAN_MODEL=${judge.replace('_', '/')}`, run('step2_5_dedup_candidates'), run('step3_judge_comments')];
}

/** What the benchmark's own judge has written in the folder so far, by judge model. */
export function pipelineResults(runDir) {
    const results = path.join(runDir, 'pipeline', 'results');
    if (!fs.existsSync(results)) return [];
    return fs.readdirSync(results).filter(judge => fs.existsSync(path.join(results, judge, 'evaluations.json'))).map(judge => ({ judge, evaluations: JSON.parse(fs.readFileSync(path.join(results, judge, 'evaluations.json'), 'utf8')) }));
}
