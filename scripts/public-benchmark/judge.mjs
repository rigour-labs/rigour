// The benchmark's judge, asked through the person's own agent CLI: the same two questions (clone.mjs `questions`), one
// pair at a time as the benchmark asks them, each answer kept as it arrives so a stopped run never pays for it again.
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { ADAPTERS, appliedProfile, backtestJudgeHomes, codexModel, defaultExec, judgeIsolation, judgeRefusal, judgeUnset, overBudget, pricedAnswer, readOnlyConfig, resolveAdapter, withJudgeHome } from './core.mjs';
import { groupsIn, matchIn, modelsIn } from './answers.mjs';

const TIMEOUT_MS = 3 * 60_000;
const TRIES = 3;
/** Questions in a row without an answer before the judge is taken to have stopped (a plan's limit, a login that ended). */
const GIVE_UP_AFTER = 5;

/** Raised when nothing more can be asked now; what was answered is kept. */
export class JudgeStopped extends Error {}

/**
 * Claude Code asked one question and nothing else: no tools, no settings, no memory, and the benchmark's system message
 * in place of its own, so what the model reads is what the benchmark's API call sends.
 */
function claudeArgs(system, question, model) {
    return ['-p', question, ...(model ? ['--model', model] : []), '--output-format', 'stream-json', '--verbose', '--max-turns', '1',
        '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--setting-sources', '', '--no-session-persistence',
        '--settings', '{"hooks":{},"outputStyle":"default"}', '--tools', '', '--system-prompt', system];
}

/** The CLI that judges: `ask(system, question)` returns its text, the models it says it used, and what it cost. */
export async function cliJudge(name, model, repo) {
    const adapter = ADAPTERS[name];
    const found = await resolveAdapter(adapter, repo, defaultExec);
    if (!found) throw new Error(`the judge needs ${adapter.binary} on this machine, signed in`);
    const { homes } = backtestJudgeHomes(path.join(repo, '.git', 'match-judge-home'));
    const isolated = withJudgeHome(judgeIsolation(name, appliedProfile()), homes[name]);
    const refused = isolated.skip ?? judgeRefusal(name, found.version, false, isolated.env);
    if (refused) throw new Error(refused);
    // Codex takes no system message of the caller's: the benchmark's goes in front of the question, after Codex's own.
    const args = (system, question) => (name === 'claude' ? claudeArgs(system, question, model) : adapter.args(`${system}\n\n${question}`, model, { version: found.version, reasoning: 'medium', ...readOnlyConfig(name, isolated.env) }));
    const configured = name === 'codex' ? model ?? codexModel(isolated.env?.CODEX_HOME ?? process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex')).model : model;
    return {
        // The model that will answer, also when the CLI's own configuration picked it: another one's answers are not this one's.
        name, version: found.version, key: `${name}-${(configured ?? 'default').replace(/[^\w.-]/g, '_')}`,
        async ask(system, question) {
            const run = await defaultExec(found.binary, args(system, question), { cwd: repo, timeoutMs: TIMEOUT_MS, unset: judgeUnset(name, {}), env: { ...adapter.env, ...isolated.env } });
            const answer = pricedAnswer(adapter.answer(run.stdout), configured);
            const reported = modelsIn(run.stdout);
            return { text: run.exitCode === 0 ? answer.text : '', failed: run.exitCode === 0 ? undefined : (answer.text || run.stderr).trim().slice(-200) || `exit ${run.exitCode}`, usd: answer.costUsd, models: reported.length ? reported : configured ? [configured] : [] };
        },
    };
}

/** Answers kept one per line, by the exact question asked: an append, so a stopped run loses at most the one in flight. */
class Answers {
    constructor(file) {
        this.file = file;
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n') : [];
        this.known = new Map(lines.flatMap(line => {
            try {
                const { key, ...answer } = JSON.parse(line);
                return [[key, answer]];
            } catch {
                return []; // the line a stopped run was writing
            }
        }));
    }
    static key(system, question) {
        return crypto.createHash('sha256').update(`${system}\0${question}`).digest('hex').slice(0, 24);
    }
    get(system, question) {
        return this.known.get(Answers.key(system, question));
    }
    keep(system, question, answer) {
        const key = Answers.key(system, question);
        this.known.set(key, answer);
        fs.appendFileSync(this.file, `${JSON.stringify({ key, ...answer })}\n`);
    }
}

/**
 * The judge over many pull requests. `store` and `caps` are the run's own: each question's dollars count toward
 * max_usd_per_day beside the reviews'. Questions do not count toward max_runs_per_day, which is about reviews: there
 * are hundreds of them, each of a few hundred words.
 */
export function matcher({ judge, questions, store, caps, file, jobs }) {
    const answers = new Answers(file);
    const spent = { asked: 0, usd: 0, unpriced: 0, models: new Set([...answers.known.values()].flatMap(a => a.models ?? [])) };
    let failures = 0;
    /** One question until `read` accepts the answer; `otherwise` is what an answered but unreadable question gets. */
    const ask = async (question, text, read, otherwise) => {
        const kept = answers.get(question.system, text);
        if (kept) return kept.value;
        let problem;
        for (let attempt = 1; attempt <= TRIES; attempt++) {
            const full = overBudget({ runs: 0, usd: store.spend().usd }, { max_usd_per_day: caps.max_usd_per_day }, 1);
            if (full) throw new JudgeStopped(full);
            const got = await judge.ask(question.system, text);
            store.addSpend(0, got.usd);
            spent.asked++;
            spent.usd += got.usd ?? 0;
            if (got.usd === undefined) spent.unpriced++;
            for (const model of got.models) spent.models.add(model);
            const value = got.failed ? undefined : read(got.text) ?? (attempt === TRIES ? otherwise : undefined);
            if (value !== undefined) {
                failures = 0;
                answers.keep(question.system, text, { value, models: got.models, ...(got.usd !== undefined ? { usd: got.usd } : {}) });
                return value;
            }
            problem = got.failed ?? `not the JSON asked for: ${got.text.slice(0, 120)}`;
        }
        if (++failures >= GIVE_UP_AFTER) throw new JudgeStopped(`${judge.name} gave no answer to ${failures} questions in a row (${problem})`);
        return { error: problem };
    };
    const inPairs = (golden, candidates) => golden.flatMap(g => candidates.map(candidate => ({ comment: g.comment, candidate, text: questions.match.text({ golden_comment: g.comment, candidate }) })));
    const dedupText = candidates => questions.dedup.text({ candidates: candidates.map((text, i) => `${i}. ${text}`).join('\n') });
    return {
        spent,
        /** How many questions these candidates still need, before any is asked. */
        open(golden, candidates) {
            const pairs = inPairs(golden, candidates).filter(p => !answers.get(questions.match.system, p.text)).length;
            return pairs + (candidates.length > 1 && !answers.get(questions.dedup.system, dedupText(candidates)) ? 1 : 0);
        },
        /** The duplicate groups and an answer for every pair, for scoring.mjs `evaluate`. */
        async judge(golden, candidates) {
            // The benchmark's own fallback when no valid grouping comes back: every candidate is its own group.
            const groups = candidates.length > 1 ? await ask(questions.dedup, dedupText(candidates), text => groupsIn(text, candidates.length), candidates.map((_, i) => [i])) : [];
            if (groups.error) return { error: groups.error };
            const queue = inPairs(golden, candidates);
            const byPair = new Map();
            // Every worker ends before a stop is passed on, so nothing is still being asked once the report is written.
            const workers = await Promise.allSettled(Array.from({ length: jobs }, async () => {
                for (let pair = queue.shift(); pair; pair = queue.shift()) byPair.set(`${pair.comment}\0${pair.candidate}`, await ask(questions.match, pair.text, matchIn));
            }));
            const stopped = workers.find(worker => worker.status === 'rejected');
            if (stopped) throw stopped.reason;
            return { groups, answerOf: (comment, candidate) => byPair.get(`${comment}\0${candidate}`) };
        },
    };
}
