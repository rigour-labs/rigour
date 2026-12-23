#!/usr/bin/env node
// Scores Rigour's reviewer on the offline set of Code Review Bench, with the agent CLI plan already on this machine.
// docs/PUBLIC_BENCHMARK.md says how to run it, what it costs and what the numbers can and cannot say.
import { execFileSync } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { parseArgs } from 'util';
import { checkout, runRepository } from './checkout.mjs';
import { hiddenTools, pick, publishedCandidates, publishedJudges, questions, readClone, sameJudge } from './clone.mjs';
import { pipelineCommands, pipelineResults, ROWS, writePipeline } from './pipeline.mjs';
import { byTier, compareRuns, costLine, judgeSection, notScored, publishedTable } from './report.mjs';
import { evaluate, PROFILES } from './scoring.mjs';

const USAGE = `Usage: pnpm benchmark:public <command> --benchmark <clone> --work <folder> [options]

  published   the published tools' scores, counted again from the clone (no model, no network)
  checkout    fetch the reviewed code of the chosen pull requests, and review nothing
  run         review, judge and report; run it again to carry on where it stopped
  report      print a run's report again
  compare     compare runs: compare --work <folder> <run> <run> [<run>...]

  --benchmark <dir>          a clone of github.com/withmartian/code-review-benchmark
  --work <dir>               where checkouts, reviews and answers are kept (outside any repository)
  --name <run>               the run's name (default: "default"); one set of settings per name
  --config <file>            the rigour.yml to review with (default: Rigour's defaults)
  --limit <n>, --repo <r>    only n pull requests, taken in turn from each project; only one project
  --judge claude|codex|none  who matches findings to golden comments (default: claude)
  --judge-model <model>      the judge's model; name one of the published judges' to compare directly
  --rejudge <tools>          judge these published tools here too (comma separated), with the same judge
  --candidates-of <judge>    whose extraction of a published tool's comments --rejudge reads (a folder of results/)
  --jobs <n>                 matching questions asked at once (default: 4)
  --profile core|strict|all  which golden categories count (default: core)
  --max-usd-per-day <n>, --max-runs-per-day <n>, --max-usd-per-review <n>
                             Rigour's spending caps for this run, instead of the settings' own`;

const OPTIONS = {
    benchmark: { type: 'string' }, work: { type: 'string' }, name: { type: 'string', default: 'default' }, config: { type: 'string' },
    limit: { type: 'string' }, repo: { type: 'string' }, judge: { type: 'string', default: 'claude' }, 'judge-model': { type: 'string' }, rejudge: { type: 'string' }, 'candidates-of': { type: 'string' },
    jobs: { type: 'string', default: '4' }, profile: { type: 'string', default: 'core' },
    'max-usd-per-day': { type: 'string' }, 'max-runs-per-day': { type: 'string' }, 'max-usd-per-review': { type: 'string' }, help: { type: 'boolean' },
};
/** Reviews in a row with no verdict before the run stops: a plan's limit or an ended login fails every one of them. */
const GIVE_UP_AFTER = 3;
const here = path.dirname(fileURLToPath(import.meta.url));

/** A mistake in how the command was called, said without a stack. */
class UsageError extends Error {}

const say = line => process.stderr.write(`${line}\n`);
const readJson = file => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : undefined);
/** Written whole or not at all, so a run stopped mid-write never leaves half a result. */
function writeJson(file, value) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(value, null, 2));
    fs.renameSync(`${file}.tmp`, file);
}

function positive(options, name, whole = true) {
    if (options[name] === undefined) return undefined;
    const value = Number(options[name]);
    if (!(value > 0) || (whole && !Number.isInteger(value))) throw new UsageError(`--${name} takes a ${whole ? 'whole ' : ''}number above 0`);
    return value;
}

/** The Rigour that reviews, by its commit (this repository's packages carry no version), marked when files differ from it. */
function rigourBuild() {
    try {
        const git = (...args) => execFileSync('git', ['-C', here, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
        return `at ${git('rev-parse', '--short', 'HEAD')}${git('status', '--porcelain', '--untracked-files=no') ? ' (with local changes)' : ''}`;
    } catch {
        return 'of an unknown commit';
    }
}

/** The settings a run reviews with, and a key for them that leaves the daily caps out: they decide when, not how. */
async function settingsOf(options) {
    const { ConfigSchema, resolveReviewer, resolveSwitch, yaml } = await import('./core.mjs');
    if (options.config && !fs.existsSync(options.config)) throw new UsageError(`no settings file at ${options.config}`);
    const parsed = ConfigSchema.safeParse(options.config ? yaml.parse(fs.readFileSync(options.config, 'utf8')) ?? {} : {});
    if (!parsed.success) throw new UsageError(`${options.config} is not a rigour.yml: ${parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
    const config = parsed.data;
    const reviewer = config.review.reviewer;
    for (const [flag, key, whole] of [['max-usd-per-day', 'max_usd_per_day', false], ['max-runs-per-day', 'max_runs_per_day', true], ['max-usd-per-review', 'max_usd_per_review', false]]) {
        const value = positive(options, flag, whole);
        if (value !== undefined) reviewer[key] = value;
    }
    // A person's own reviewer settings and RIGOUR_REVIEWER_* win over rigour.yml, so a number would be theirs alone. Their lower caps still hold.
    const chosen = r => JSON.stringify({ ...r, max_runs_per_day: 0, max_usd_per_day: 0, max_usd_per_review: 0, usd_per_day_from: 0, enabled: 0, source: 0, refused: 0 });
    const own = resolveReviewer(config);
    if (chosen(own) !== chosen(resolveReviewer(config, {}, {}, {})) || resolveSwitch('orchestrator', config).source !== 'team') {
        throw new UsageError('your own reviewer settings (~/.rigour/settings.json or a RIGOUR_REVIEWER_* variable) would change this review, and nobody else could reproduce it: put them in the file you give --config, and run with RIGOUR_HOME set to an empty folder and those variables unset');
    }
    const { max_runs_per_day: _runs, max_usd_per_day: _usd, ...kept } = reviewer;
    const key = crypto.createHash('sha256').update(JSON.stringify({ ...config, review: { ...config.review, reviewer: kept } })).digest('hex').slice(0, 12);
    return { config, caps: own, key, file: options.config ? path.basename(options.config) : "Rigour's defaults" };
}

const runDirOf = (work, name) => path.join(work, 'runs', name);
const reviewFile = (runDir, id) => path.join(runDir, 'reviews', `${id}.json`);
const reviewsOf = (clone, runDir) => clone.entries.map(entry => ({ entry, review: readJson(reviewFile(runDir, entry.id)) }));

/** Reviews what is not reviewed yet, one after another, and stops at a cap or when the CLI stops answering. */
async function reviewAll({ clone, work, runDir, entries, settings, build }) {
    const { defaultExec, overBudget, VerdictStore } = await import('./core.mjs');
    const { reviewOne } = await import('./review.mjs');
    const repo = await runRepository(work, runDir);
    const store = await VerdictStore.open(repo, defaultExec);
    const todo = entries.filter(entry => !readJson(reviewFile(runDir, entry.id))?.answered);
    say(`${entries.length - todo.length} of ${entries.length} chosen pull request(s) already reviewed, ${todo.length} to go; caps today: ${settings.caps.max_runs_per_day ?? 'no'} runs, $${settings.caps.max_usd_per_day ?? 'no'}, $${settings.caps.max_usd_per_review ?? 'no'} a review`);
    let silent = 0;
    for (const [i, entry] of todo.entries()) {
        const full = overBudget(store.spend(), settings.caps, 1);
        if (full) return { repo, store, stopped: full };
        say(`[${i + 1}/${todo.length}] ${entry.id}`);
        // What earlier tries without a verdict cost stays in the count.
        const earlier = readJson(reviewFile(runDir, entry.id));
        const failedUsd = (earlier?.failedUsd ?? 0) + (earlier?.usd ?? 0);
        const keep = result => writeJson(reviewFile(runDir, entry.id), { url: entry.url, failedUsd, ...result });
        const commits = await checkout(work, entry);
        if (commits.why) {
            keep({ id: entry.id, answered: false, why: `${commits.why}${entry.note ? ` (the benchmark notes: ${entry.note})` : ''}`, findings: [] });
            continue;
        }
        const offLimits = [clone.root, fs.realpathSync(clone.root), work, fs.realpathSync(work)];
        const result = await reviewOne({ repo, config: settings.config, settings: settings.file, id: entry.id, commits, offLimits, progress: say });
        keep({ ...result, rigour: build, settings: settings.key, source: { from: commits.from, base: commits.originalBase, head: commits.originalHead, files: commits.files } });
        silent = result.answered ? 0 : silent + 1;
        if (silent === GIVE_UP_AFTER) return { repo, store, stopped: `${silent} reviews in a row gave no verdict (${result.why})` };
    }
    return { repo, store };
}

/** Matches the findings of every review so far, and of the published tools asked for, and keeps each pull request's evaluation. */
async function judgeAll({ clone, work, runDir, options, settings, repo, store }) {
    const { cliJudge, JudgeStopped, matcher } = await import('./judge.mjs');
    const judge = await cliJudge(options.judge, options['judge-model'], repo);
    const ask = file => matcher({ judge, questions: questions(clone), store, caps: settings.caps, jobs: positive(options, 'jobs'), file });
    const dir = path.join(runDir, 'judged', judge.key);
    // Rigour's findings are asked about once per run, so two runs with the same settings show the judge's own wavering too.
    const [ours, theirs] = [ask(path.join(dir, 'answers.jsonl')), ask(path.join(work, 'judged', `${judge.key}.jsonl`))];
    const tools = (options.rejudge ?? '').split(',').map(t => t.trim()).filter(Boolean);
    const from = options['candidates-of'] ?? sameJudge(publishedJudges(clone), options['judge-model']) ?? publishedJudges(clone)[0];
    const candidatesOf = tools.length ? publishedCandidates(clone, from) : {};
    const jobsToJudge = reviewsOf(clone, runDir).filter(({ review }) => review?.answered).flatMap(({ entry, review }) => [
        { entry, asker: ours, rows: ROWS, findings: review.findings },
        ...tools.map(tool => ({ entry, asker: theirs, rows: [[tool, () => true]], findings: (candidatesOf[entry.url]?.[tool] ?? []).filter(c => c.text) })),
    ]);
    const open = jobsToJudge.reduce((n, w) => n + w.asker.open(w.entry.golden, w.findings.map(f => f.text)), 0);
    say(`${open} matching question(s) to ask ${judge.name}${options['judge-model'] ? ` (${options['judge-model']})` : ''}, ${options.jobs} at a time`);
    const evaluations = {};
    const unanswered = {};
    let stopped;
    for (const { entry, asker, rows, findings } of jobsToJudge) {
        const texts = findings.map(f => f.text);
        let judged;
        try {
            judged = stopped && asker.open(entry.golden, texts) ? { error: stopped } : await asker.judge(entry.golden, texts);
        } catch (error) {
            if (!(error instanceof JudgeStopped)) throw error;
            stopped = error.message;
            judged = { error: stopped };
        }
        for (const [tool, counts] of rows) {
            const kept = texts.map((_, i) => i).filter(i => counts(findings[i]));
            // The same answers serve both rows: the duplicate groups are cut to the findings the row counts.
            const groups = judged.error ? [] : judged.groups.map(g => g.map(i => kept.indexOf(i)).filter(i => i >= 0));
            const evaluation = judged.error ? undefined : evaluate(entry.golden, kept.map(i => texts[i]), groups, judged.answerOf);
            if (evaluation && !evaluation.errors_count) (evaluations[entry.url] ??= {})[tool] = { ...evaluation, tool };
            else if (tool === 'rigour') unanswered[entry.id] = judged.error ?? evaluation.errors[0].error;
        }
    }
    const [asked, usd, unpriced] = ['asked', 'usd', 'unpriced'].map(key => ours.spent[key] + theirs.spent[key]);
    const before = readJson(path.join(dir, 'judge.json'));
    writeJson(path.join(dir, 'evaluations.json'), evaluations);
    writeJson(path.join(dir, 'judge.json'), {
        through: `${judge.name} ${judge.version}`, models: [...ours.spent.models].sort(), unanswered,
        asked: asked + (before?.asked ?? 0), usd: usd + (before?.usd ?? 0), unpriced: unpriced + (before?.unpriced ?? 0),
        ...(tools.length ? { rejudged: { tools, candidatesFrom: from } } : {}),
    });
    return stopped;
}

/** Why each pull request without a score has none. */
function reasons(clone, runDir, evaluations, unanswered) {
    return reviewsOf(clone, runDir).filter(({ entry }) => !evaluations[entry.url]?.rigour).map(({ entry, review }) => ({
        id: entry.id,
        why: !review ? 'not reviewed yet' : !review.answered ? review.why : unanswered?.[entry.id] ? `the judge did not answer: ${unanswered[entry.id]}` : 'reviewed, not judged yet',
    }));
}

/** Every judge's verdict on a run so far, printed and saved. */
function report({ clone, work, name, profile }) {
    const runDir = runDirOf(work, name);
    const run = readJson(path.join(runDir, 'run.json'));
    if (!run) throw new UsageError(`no run "${name}" in ${work}`);
    const tried = reviewsOf(clone, runDir).map(r => r.review).filter(Boolean);
    const reviews = tried.filter(r => r.answered);
    const failedUsd = tried.reduce((n, r) => n + (r.failedUsd ?? 0) + (r.answered ? 0 : r.usd ?? 0), 0);
    const hidden = hiddenTools(clone);
    const builds = [...new Set(reviews.map(r => r.rigour))];
    const models = [...new Set(reviews.flatMap(r => (r.models.length ? r.models : r.judges.map(j => `${j.judge}, model ${j.model ?? 'not named by the CLI'}`))))];
    const head = [
        `Code Review Bench, offline set (clone at ${clone.commit}), profile ${profile}. Run "${name}", settings: ${run.file} (${run.settings}).`,
        `Reviewed by Rigour ${builds.join(' and ') || '(nothing reviewed yet)'}${models.length ? ` with ${models.join(' and ')}` : ''}, without the pull requests' descriptions.`,
        ...(builds.length > 1 ? ['WARNING: more than one build of Rigour made these reviews; start a new run for a number of one build.'] : []),
        ...(reviews.length ? [costLine(reviews, failedUsd)] : []),
    ];
    const judgedDir = path.join(runDir, 'judged');
    const sections = [
        ...(fs.existsSync(judgedDir) ? fs.readdirSync(judgedDir) : []).map(key => ({ evaluations: readJson(path.join(judgedDir, key, 'evaluations.json')) ?? {}, judge: readJson(path.join(judgedDir, key, 'judge.json')) })).filter(s => s.judge),
        ...pipelineResults(runDir).map(({ judge, evaluations }) => ({ evaluations, judge: { pipeline: judge } })),
    ];
    const lines = [...head];
    const json = { benchmark: clone.commit, run: name, settings: run, profile, rigour: builds, reviewerModels: models, reviews: reviews.length, usd: reviews.reduce((n, r) => n + (r.usd ?? 0), 0), failedUsd, judges: [] };
    for (const { evaluations, judge } of sections) {
        const scored = Object.fromEntries(Object.entries(evaluations).filter(([, tools]) => tools.rigour));
        const missing = reasons(clone, runDir, scored, judge.unanswered);
        lines.push('');
        if (Object.keys(scored).length === 0) lines.push(`Judge ${judge.pipeline ?? judge.through}: nothing scored yet.`);
        else {
            const section = judgeSection(clone, { evaluations: scored, judge, profile, hidden });
            const tiers = byTier(reviews, scored);
            lines.push(...section.lines, '', `What Rigour reported: ${Object.entries(tiers).map(([tier, n]) => `${n.findings} ${tier} (${n.matched} matched)`).join(', ') || 'no finding'}. "rigour" counts all of it, "rigour-blocking" only checks and blocking findings.`);
            if (judge.asked) lines.push(`Judging: ${judge.asked} question(s) asked, $${judge.usd.toFixed(2)} at API prices${judge.unpriced ? ` (${judge.unpriced} reported no cost)` : ''}.`);
            if (judge.rejudged) lines.push(`Judged here again: ${judge.rejudged.tools.join(', ')}, from the comments ${judge.rejudged.candidatesFrom} extracted.`);
            json.judges.push({ ...section.json, tiers, notScored: missing });
        }
        lines.push(...notScored(missing));
    }
    if (!sections.length) lines.push('', 'Nothing judged yet.', ...notScored(reasons(clone, runDir, {}, undefined)));
    const text = lines.join('\n');
    writeJson(path.join(runDir, 'report.json'), json);
    fs.writeFileSync(path.join(runDir, 'report.txt'), `${text}\n`);
    console.log(text);
}

async function runCommand({ clone, work, options, entries }) {
    if (!['claude', 'codex', 'none'].includes(options.judge)) throw new UsageError('--judge is claude, codex or none');
    if (!/^[\w][\w.-]*$/.test(options.name)) throw new UsageError('--name takes letters, digits, dots, dashes and underscores');
    positive(options, 'jobs');
    const settings = await settingsOf(options);
    const runDir = runDirOf(work, options.name);
    const started = readJson(path.join(runDir, 'run.json'));
    if (started && started.settings !== settings.key) throw new UsageError(`run "${options.name}" was started with other settings (${started.file}, ${started.settings}; these are ${settings.file}, ${settings.key}): give these another --name`);
    if (!started) writeJson(path.join(runDir, 'run.json'), { settings: settings.key, file: settings.file, started: new Date().toISOString(), config: settings.config.review.reviewer });
    const { repo, store, stopped } = await reviewAll({ clone, work, runDir, entries, settings, build: rigourBuild() });
    const reviews = reviewsOf(clone, runDir).map(r => r.review).filter(r => r?.answered);
    const pipeline = writePipeline(clone, runDir, reviews);
    const judgeStopped = options.judge === 'none' || reviews.length === 0 ? undefined : await judgeAll({ clone, work, runDir, options, settings, repo, store });
    report({ clone, work, name: options.name, profile: options.profile });
    if (options.judge === 'none') console.log(`\nTo judge with the benchmark's own code and an API key:\n${pipelineCommands(clone, pipeline, publishedJudges(clone).at(-1)).map(line => `  ${line}`).join('\n')}\nthen: pnpm benchmark:public report with the same --benchmark, --work and --name`);
    for (const why of [stopped, judgeStopped]) if (why) console.log(`\nSTOPPED: ${why}\nRun the same command again to carry on; nothing answered is asked again.`);
    return stopped || judgeStopped ? 1 : 0;
}

async function checkoutCommand(clone, work, entries) {
    let missing = 0;
    for (const entry of entries) {
        const made = await checkout(work, entry);
        if (made.why) missing++;
        console.log(made.why ? `${entry.id}: NOT AVAILABLE, ${made.why}` : `${entry.id}: ${made.files} changed file(s), ${made.originalBase.slice(0, 9)}...${made.originalHead.slice(0, 9)} from ${made.from}${made.confirmed ? '' : ' (the original pull request could not be read to confirm the head)'}${entry.note ? `; the benchmark notes: ${entry.note}` : ''}`);
    }
    return missing ? 1 : 0;
}

/** One judge's evaluations of a run to compare: its own CLI judge's, or the benchmark pipeline's. */
function comparable(clone, work, name, judgeKey) {
    const runDir = runDirOf(work, name);
    const run = readJson(path.join(runDir, 'run.json'));
    if (!run) throw new UsageError(`no run "${name}" in ${work}`);
    const reviews = reviewsOf(clone, runDir).map(r => r.review).filter(r => r?.answered);
    const evaluations = readJson(path.join(runDir, 'judged', judgeKey, 'evaluations.json')) ?? pipelineResults(runDir).find(p => p.judge === judgeKey)?.evaluations;
    // The same settings are the same run only with the same Rigour and the same model behind the reviews.
    const identity = JSON.stringify([run.settings, [...new Set(reviews.map(r => r.rigour))].sort(), [...new Set(reviews.flatMap(r => r.models))].sort()]);
    return { name, evaluations, reviews, identity };
}

function compareCommand(clone, work, names, profile) {
    if (names.length < 2) throw new UsageError('compare takes two or more run names');
    const judgesOf = name => {
        const dir = path.join(runDirOf(work, name), 'judged');
        return [...(fs.existsSync(dir) ? fs.readdirSync(dir) : []), ...pipelineResults(runDirOf(work, name)).map(p => p.judge)];
    };
    const shared = judgesOf(names[0]).filter(judge => names.every(name => judgesOf(name).includes(judge)));
    // One folder may hold two models' answers: a CLI whose default model moved between the runs is not the same judge.
    const modelsOf = (name, judge) => (readJson(path.join(runDirOf(work, name), 'judged', judge, 'judge.json'))?.models ?? []).join(' and ');
    const moved = shared.filter(judge => new Set(names.map(name => modelsOf(name, judge))).size > 1);
    for (const judge of moved) console.log(`Not compared under ${judge}: it was ${names.map(name => `${modelsOf(name, judge) || 'a model it did not name'} for ${name}`).join(', ')}.`);
    const same = shared.filter(judge => !moved.includes(judge));
    if (!same.length) throw new UsageError('no judge scored every one of these runs: runs compare only under the same judge');
    for (const judge of same) {
        const { lines, json } = compareRuns(clone, names.map(name => comparable(clone, work, name, judge)), profile);
        console.log([`Judge: ${judge}.`, ...lines].join('\n'));
        writeJson(path.join(work, 'compared', `${names.join('-vs-')}.${judge}.json`), json);
    }
}

async function main() {
    const { values: options, positionals: [command, ...rest] } = parseArgs({ options: OPTIONS, allowPositionals: true });
    if (options.help || !command) {
        console.log(USAGE);
        return options.help ? 0 : 2;
    }
    if (!options.benchmark) throw new UsageError('--benchmark names your clone: git clone https://github.com/withmartian/code-review-benchmark');
    if (!Object.hasOwn(PROFILES, options.profile)) throw new UsageError(`--profile is ${Object.keys(PROFILES).join(', ')}`);
    const clone = readClone(options.benchmark);
    if (command === 'published') {
        const hidden = hiddenTools(clone);
        for (const judge of publishedJudges(clone)) console.log(`${publishedTable(clone, judge, options.profile, hidden).join('\n')}\n`);
        return 0;
    }
    if (!options.work) throw new UsageError('--work names a folder to keep checkouts and results in');
    const work = path.resolve(options.work);
    fs.mkdirSync(work, { recursive: true });
    if (command === 'report') return report({ clone, work, name: options.name, profile: options.profile });
    if (command === 'compare') return compareCommand(clone, work, rest, options.profile);
    const entries = pick(clone.entries, { repo: options.repo, limit: positive(options, 'limit') });
    if (command === 'checkout') return checkoutCommand(clone, work, entries);
    if (command === 'run') return runCommand({ clone, work, options, entries });
    throw new UsageError(`no command "${command}"\n\n${USAGE}`);
}

try {
    process.exitCode = (await main()) ?? 0;
} catch (error) {
    if (!(error instanceof UsageError) && !/^ERR_PARSE_ARGS/.test(error.code ?? '')) throw error;
    console.error(error.message);
    process.exitCode = 2;
}
