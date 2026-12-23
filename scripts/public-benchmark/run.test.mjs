import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { EMPTY_VERDICT, installFakeJudges } from '../../packages/rigour-core/src/review/reviewer/__tests__/judge-fakes.ts';
import { makeBenchmark } from './fixtures.mjs';

const RUN = path.join(path.dirname(fileURLToPath(import.meta.url)), 'run.mjs');
const finding = (issue, over = {}) => ({ class: 'correctness', severity: 'blocking', file: 'src/job.ts', line: 1, issue, input: 'two runs at once', consequence: 'the second one reads stale rows', quote: 'export function job() {', ...over });
/** One answer that serves both as a review and as a match, since a fake CLI says the same to every question. */
const says = (findings, match) => JSON.stringify({ ...EMPTY_VERDICT, findings, match, confidence: 0.9, reasoning: 'made up', groups: findings.map((_, i) => [i]) });

// The fake CLIs are scripts with a shebang line, which Windows does not run.
const options = { skip: process.platform === 'win32' };
let bench;
let judges;
let home;
before(() => {
    if (options.skip) return;
    bench = makeBenchmark();
    judges = installFakeJudges();
    home = path.join(bench.root, 'home');
    fs.mkdirSync(home);
});
after(() => {
    judges?.remove();
    bench?.remove();
});

const work = name => path.join(bench.root, name);
function rigour(command, workName, ...args) {
    const env = { ...process.env, ...bench.env, RIGOUR_HOME: home, HOME: home, CODEX_HOME: path.join(home, '.codex') };
    for (const name of ['RIGOUR_REVIEWER_MODE', 'RIGOUR_REVIEWER_PANEL', 'RIGOUR_REVIEWER_ORCHESTRATOR', 'RIGOUR_OFFLINE']) delete env[name];
    const run = spawnSync(process.execPath, [RUN, command, '--benchmark', bench.clone, '--work', work(workName), ...args], { encoding: 'utf8', env: { ...env, ...(rigour.env ?? {}) } });
    return { status: run.status, out: run.stdout, err: run.stderr };
}
const report = (workName, name = 'default') => JSON.parse(fs.readFileSync(path.join(work(workName), 'runs', name, 'report.json'), 'utf8'));
/** The fake CLI's runs that asked for a review, and those that asked the benchmark's questions. */
const asked = () => ({ reviews: judges.runs().filter(r => r.prompt.includes('prior_points')), questions: judges.runs().filter(r => /^Same problem\?|^Which are the same\?/.test(r.prompt)) });

test('checkout finds the reviewed code, cuts what main did later, and names what it cannot find', options, () => {
    const { status, out } = rigour('checkout', 'checkout');
    assert.equal(status, 1); // two of the four are not available
    assert.match(out, new RegExp(`shop-1: 2 changed file\\(s\\), ${bench.left.slice(0, 9)}\\.\\.\\.${bench.head.slice(0, 9)} from https://github.com/copies/shop__coderabbit__PR1`));
    assert.match(out, /blog-2: NOT AVAILABLE, the pull request is at \w+, and coderabbit reviewed \w+/);
    assert.match(out, /shop-3: NOT AVAILABLE, the reviewed commit could not be found/);
    const git = (...args) => execFileSync('git', ['-C', path.join(work('checkout'), 'snapshots.git'), ...args], { encoding: 'utf8' }).trim();
    const { head } = JSON.parse(fs.readFileSync(path.join(work('checkout'), 'checkouts.json'), 'utf8'))['shop-1'];
    assert.deepEqual(git('ls-tree', '-r', '--name-only', head).split('\n'), ['a.ts', 'b.ts', 'src/job.ts', 'src/note.ts']); // no later-fix.ts
    assert.equal(git('rev-list', '--count', head), '2'); // the base and the change, no history
});

test('a run reviews blind, asks the benchmark its own questions, and never asks or pays twice', options, () => {
    judges.behave({ answer: says([finding('never locks'), finding('the comment is stale', { severity: 'should', line: 2, quote: 'return 1;' })], true) });
    const first = rigour('run', 'full', '--judge-model', 'judge-one');
    assert.equal(first.status, 0, first.err);
    const { reviews, questions } = asked();
    assert.equal(reviews.length, 2); // shop-1 and blog-4
    for (const r of reviews) {
        assert.deepEqual(r.files.sort(), ['.git', 'a.ts', 'b.ts', 'src']);
        assert.ok(!r.argv.includes('gh'));
        assert.doesNotMatch(r.prompt, /never locks|badly named|pull request 0/); // no golden comment, no title
    }
    // shop-1: 2 golden comments x 2 findings; blog-4: 1 x 2; and one grouping, the same question for both.
    assert.equal(questions.length, 7);
    // Several are asked at once, so any of them may be written down first.
    const match = questions.find(q => /^Same problem\?\nGolden: the job .*\nCandidate: src\/job\.ts:1: never locks\n/.test(q.prompt));
    assert.ok(match);
    assert.match(match.prompt, /^Same problem\?\nGolden: the job .*\nCandidate: src\/job\.ts:1: never locks\nInput: two runs at once\nConsequence: the second one reads stale rows\nAnswer \{"match": true\}$/);
    assert.equal(match.argv[match.argv.indexOf('--system-prompt') + 1], 'You match comments.');
    assert.equal(match.argv[match.argv.indexOf('--tools') + 1], '');
    assert.equal(match.argv[match.argv.indexOf('--model') + 1], 'judge-one');

    // Everything matches: both core golden comments found; the style one counts neither way.
    const [judged] = report('full').judges;
    assert.deepEqual([judged.scored, judged.of, judged.comparable], [2, 4, true]);
    assert.deepEqual([judged.tools.rigour.tp, judged.tools.rigour.fp, judged.tools.rigour.fn, judged.tools.rigour.perPr], [2, 0, 0, 2]);
    assert.equal(judged.tools['rigour-blocking'].perPr, 1);
    assert.deepEqual([judged.published.coderabbit.tp, judged.published.coderabbit.fp, judged.published.coderabbit.fn], [1, 2, 1]);
    assert.deepEqual(judged.tiers, { blocking: { findings: 2, matched: 2 }, 'should-fix': { findings: 2, matched: 2 } });
    assert.match(first.out, /PARTIAL: 2 of 4 pull requests scored\. Every number below is on those 2 only/);
    assert.match(first.out, /scored by the same judge model \(anthropic_judge-one\)/);
    assert.match(first.out, /left out, scored on an older set of golden comments: short/);
    assert.doesNotMatch(first.out, /oldtool|INDICATIVE/);
    assert.match(first.out, /blog-2: the pull request is at/);
    assert.match(first.out, /shop-3: the reviewed commit could not be found.*the benchmark notes: reviewed commit is not in the repo/);
    assert.match(first.out, /Reviews: 2 made, \$0\.02 at API prices, \$0\.01 each/);

    const before = judges.runs().length;
    const again = rigour('run', 'full', '--judge-model', 'judge-one');
    assert.equal(again.status, 0, again.err);
    assert.equal(judges.runs().length, before);
    assert.deepEqual(report('full').judges, report('full').judges);
    // Other settings under the same name would mix two reviewers in one number.
    fs.writeFileSync(path.join(bench.root, 'second.yml'), 'version: 1\nreview:\n  reviewer:\n    second_look: on\n');
    const mixed = rigour('run', 'full', '--config', path.join(bench.root, 'second.yml'));
    assert.equal(mixed.status, 2);
    assert.match(mixed.err, /was started with other settings/);
    assert.equal(judges.runs().length, before);
});

test('a judge no published result used gives an indicative report, with a published tool judged again beside it', options, () => {
    judges.behave({ answer: says([], false) });
    const before = asked().reviews.length;
    const { status, out, err } = rigour('run', 'full', '--judge', 'codex', '--judge-model', 'judge-nine', '--rejudge', 'coderabbit', '--candidates-of', 'openai_judge-two');
    assert.equal(status, 0, err);
    assert.equal(asked().reviews.length, before); // another judge, the same reviews
    assert.match(out, /INDICATIVE ONLY: no published result was judged by this model/);
    assert.match(out, /Judge: judge-nine, through codex /);
    assert.match(out, /Judged here again: coderabbit, from the comments openai_judge-two extracted/);
    // Lowest to highest over the two published judges: 1 of 3 and 1 of 7 comments right.
    assert.match(out, /coderabbit +14-33% +50-50% +22-40% +2/);
    const { tools, comparable } = report('full').judges.find(j => j.judge.models?.includes('judge-nine'));
    assert.equal(comparable, false);
    assert.deepEqual([tools.rigour.tp, tools.rigour.fp, tools.rigour.fn, tools.coderabbit.fp], [0, 4, 2, 2]);
});

test('questions the judge leaves unanswered leave the pull request unscored, never scored as a miss', options, () => {
    judges.behave({ answer: 'no JSON here' });
    const silent = rigour('run', 'full', '--judge-model', 'judge-ten');
    assert.match(silent.out, /nothing scored yet/);
    assert.match(silent.out, /the judge did not answer: not the JSON asked for: no JSON here/);
    judges.behave({ answer: says([], true) });
    rigour('run', 'full', '--judge-model', 'judge-ten');
    assert.equal(report('full').judges.find(j => j.judge.models?.includes('judge-ten')).tools.rigour.tp, 2);

    // The questions' dollars count toward the day's cap beside the reviews', and nothing is asked past it.
    const before = judges.runs().length;
    const capped = rigour('run', 'full', '--judge-model', 'judge-eleven', '--max-usd-per-day', '0.02');
    assert.equal(capped.status, 1);
    assert.match(capped.out, /STOPPED: the daily cost cap is reached/);
    assert.match(capped.out, /shop-1, blog-4: the judge did not answer: the daily cost cap is reached/);
    assert.equal(judges.runs().length, before);
});

test("the findings are written for the benchmark's own pipeline, whose judge's results are then read back", options, () => {
    const run = rigour('run', 'full', '--judge', 'none');
    assert.equal(run.status, 0, run.err);
    assert.match(run.out, /export MARTIAN_MODEL=openai\/judge-two/);
    const results = path.join(work('full'), 'runs', 'default', 'pipeline', 'results');
    const read = file => JSON.parse(fs.readFileSync(path.join(results, file), 'utf8'));
    const [blocking, should] = read('anthropic_judge-one/candidates.json')[bench.shop].rigour;
    assert.deepEqual(blocking, { text: 'src/job.ts:1: never locks\nInput: two runs at once\nConsequence: the second one reads stale rows', path: 'src/job.ts', line: 1, source: 'rigour' });
    assert.equal(should.line, 2);
    assert.deepEqual(read('openai_judge-two/candidates.json')[bench.shop]['rigour-blocking'], [blocking]);
    const data = read('benchmark_data.json');
    assert.deepEqual(Object.keys(data), [bench.shop, bench.blog]);
    assert.deepEqual([data[bench.shop].golden_comments.length, data[bench.shop].reviews.map(r => r.tool)], [2, ['rigour', 'rigour-blocking']]);
    // What step 3 writes there.
    fs.writeFileSync(path.join(results, 'openai_judge-two', 'evaluations.json'), JSON.stringify({ [bench.shop]: { rigour: { skipped: false, true_positives: [{ golden_comment: 'the job never locks', category: 'concurrency' }], false_negatives: [], false_positives: [], fp: 0, total_candidates: 1 } } }));
    const { out } = rigour('report', 'full');
    assert.match(out, /Judge: the benchmark's own pipeline \(openai_judge-two\)/);
    assert.match(out, /scored by the same judge model \(openai_judge-two\)/);
    assert.match(out, /PARTIAL: 1 of 4/);
});

test('a run stops at the caps and when the CLI stops answering, says so, and carries on later', options, () => {
    judges.behave({ answer: says([], true) });
    const capped = rigour('run', 'capped', '--judge', 'none', '--max-runs-per-day', '1');
    assert.equal(capped.status, 1);
    assert.match(capped.out, /STOPPED: the daily run cap is reached: 1 of 1 agent runs used today/);
    assert.equal(report('capped').reviews, 1);
    const before = asked().reviews.length;
    const more = rigour('run', 'capped', '--judge', 'none', '--max-runs-per-day', '9');
    assert.equal(more.status, 0, more.err); // the caps decide when a review runs, not how: the same run carries on
    assert.equal(asked().reviews.length, before + 1);

    judges.behave({ answer: 'You have reached your usage limit', exitCode: 1 });
    const silent = rigour('run', 'silent', '--judge', 'none', '--repo', 'shop');
    assert.equal(report('silent').reviews, 0);
    assert.match(silent.out, /shop-1: claude: no (?:valid verdict|answer)/);
    judges.behave({ answer: says([], true) });
    const answered = rigour('run', 'silent', '--judge', 'none', '--repo', 'shop');
    assert.equal(report('silent').reviews, 1);
    assert.match(answered.out, /Reviews: 1 made, \$0\.01 .*, and \$0\.02 on tries that gave no verdict/); // asked twice, answered neither time
});

test('two settings are compared only against how much a repeated run differs', options, () => {
    const config = path.join(bench.root, 'orchestrated.yml');
    fs.writeFileSync(config, 'version: 1\nreview:\n  reviewer:\n    orchestrator: on\n');
    const named = (name, match, ...args) => {
        judges.behave({ answer: says([finding('never locks')], match) });
        const run = rigour('run', 'compare', '--name', name, '--repo', 'shop', '--judge-model', 'judge-one', ...args);
        assert.equal(run.status, 0, run.err);
    };
    named('a', true);
    named('b', false, '--config', config);
    const two = rigour('compare', 'compare', 'a', 'b');
    assert.equal(two.status, 0, two.err);
    assert.match(two.out, /No two of these runs have the same settings, so how much a run differs from itself is not known/);
    assert.match(two.out, /a to b: F1 -100\.0 points .* not shown to be real, cannot be judged without a repeated run/);
    named('a-again', true);
    const three = rigour('compare', 'compare', 'a', 'a-again', 'b');
    assert.match(three.out, /a and a-again have the same settings: F1 differs by 0\.0 points, and 0 of 1 pull requests scored differently/);
    assert.match(three.out, /a to b: F1 -100\.0 points \(95% interval -100\.0 to -100\.0\): a real difference here/);
    assert.match(three.out, /PARTIAL: 1 of 4/);
});

test("a judge is the model that answers, also one Codex's own configuration names", options, () => {
    const codex = path.join(home, '.codex', 'config.toml');
    const judgedWith = model => {
        fs.mkdirSync(path.dirname(codex), { recursive: true });
        fs.writeFileSync(codex, `model = "${model}"\n`);
        judges.behave({ answer: says([finding('never locks')], true) });
        const calls = () => judges.runs().filter(r => r.name === 'codex').length;
        const before = calls();
        const { status, err } = rigour('run', 'compare', '--name', 'a', '--repo', 'shop', '--judge', 'codex');
        assert.equal(status, 0, err);
        return calls() - before;
    };
    assert.ok(judgedWith('judge-five') > 0);
    assert.equal(judgedWith('judge-five'), 0); // answered already
    assert.ok(judgedWith('judge-six') > 0); // another model, never the first one's answers
    assert.deepEqual(fs.readdirSync(path.join(work('compare'), 'runs', 'a', 'judged')).filter(d => d.startsWith('codex')).sort(), ['codex-judge-five', 'codex-judge-six']);
    fs.rmSync(codex);
});

test('runs one folder says two models judged are not compared', options, () => {
    const file = path.join(work('compare'), 'runs', 'b', 'judged', 'claude-judge-one', 'judge.json');
    const kept = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(kept), models: ['judge-two'] }));
    const { status, out } = rigour('compare', 'compare', 'a', 'b');
    fs.writeFileSync(file, kept);
    assert.equal(status, 2);
    assert.match(out, /Not compared under claude-judge-one: it was judge-one for a, judge-two for b\./);
});

test("a person's own reviewer settings, which nobody else could reproduce, are refused", options, () => {
    rigour.env = { RIGOUR_REVIEWER_MODE: 'cross' };
    const { status, err } = rigour('run', 'own');
    rigour.env = undefined;
    assert.equal(status, 2);
    assert.match(err, /your own reviewer settings .* nobody else could reproduce it/);
});
