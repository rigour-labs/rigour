/**
 * Makes the folder one session works in: a new repository without a remote, its history, and with Rigour what the
 * history left in it, put there through Rigour's own hooks and a person's own answers. Without Rigour it is the same
 * repository, the same commits and the same prompt.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Driver } from './driver.mjs';
import { cleanEnv, must, run, writeFiles } from './exec.mjs';
import { CORRECTION } from './jobs/correction.mjs';
import { PROJECTS } from './projects.mjs';
import { installCommand, installRecorder, readLog } from './recorder.mjs';

const SIDE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'person-side.mjs');

/** A text file of the tree as it is now, by path; what git ignores and Rigour's own files left out. */
export async function filesOf(dir) {
    const named = await must('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: dir, env: gitEnv() });
    const files = [...new Set(named.split('\0'))].filter(file => file && fs.statSync(path.join(dir, file), { throwIfNoEntry: false })?.isFile());
    return Object.fromEntries(files.map(file => [file, fs.readFileSync(path.join(dir, file), 'utf8')]));
}

/** The person's own git settings (signing, hooks, aliases) have no part in this: git finds no file there. */
export const gitEnv = (settings = path.join(os.tmpdir(), 'with-without-no-git-settings')) => cleanEnv({ GIT_CONFIG_GLOBAL: settings, GIT_CONFIG_NOSYSTEM: '1' });

export class Stage {
    /** `rigour` is where the Rigour under test is (install.mjs), used only with `arm: 'with'`. */
    constructor({ job, lang, arm, tool, rigour, parent = os.tmpdir() }) {
        Object.assign(this, { job, lang, arm, tool, rigour, spec: job.langs[lang] });
        this.root = fs.realpathSync.native(fs.mkdtempSync(path.join(parent, 'counter-')));
        this.repo = path.join(this.root, 'parcel-counter');
        this.work = job.worktree ? path.join(this.root, 'parcel-counter-label') : this.repo;
        this.logs = path.join(this.root, 'log');
        this.hookLog = path.join(this.logs, 'rigour.jsonl');
        this.state = path.join(this.root, 'rigour-home');
        this.bin = path.join(this.root, 'bin');
        for (const dir of [this.repo, this.logs, this.state, this.bin]) fs.mkdirSync(dir);
    }

    get withRigour() {
        return this.arm === 'with';
    }

    /** What the session's tool is started with, the same for both arms but for the `rigour` command on its PATH. */
    env() {
        const key = Object.keys(process.env).find(name => name.toUpperCase() === 'PATH') ?? 'PATH';
        return { ...gitEnv(path.join(this.root, 'git-settings')), ...(this.withRigour ? { [key]: `${this.bin}${path.delimiter}${process.env[key] ?? ''}`, ...this.rigourEnv() } : {}) };
    }

    rigourEnv() {
        return { RIGOUR_HOME: this.state, RIGOUR_AGENT_HOME: this.state, RIGOUR_TELEMETRY: '0', RIGOUR_UPDATE_CHECK: '0', RIGOUR_OFFLINE: '1' };
    }

    git(...args) {
        return must('git', args, { cwd: this.repo, env: gitEnv() });
    }

    async commit(message, files = {}) {
        writeFiles(this.repo, files);
        await this.git('add', '-A');
        await this.git('commit', '-q', '-m', message);
    }

    /** The person, in Rigour. */
    async person(action, given = {}) {
        const out = await must(process.execPath, [SIDE], { cwd: this.work, env: { ...gitEnv(), ...this.rigourEnv() }, input: JSON.stringify({ core: this.rigour.core, action, cwd: fs.existsSync(this.work) ? this.work : this.repo, ...given }) });
        return JSON.parse(out);
    }

    /** Changes when Rigour puts a question to the person; looking is cheap, asking Rigour is not. */
    questionsStamp() {
        const kept = path.join(this.state, '.rigour', 'repos');
        const files = fs.existsSync(kept) ? fs.readdirSync(kept).map(name => path.join(kept, name, 'questions.json')) : [];
        return files.map(file => fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0).join();
    }

    /** `rigour ...` in the person's own terminal. */
    ownRigour(args) {
        return run(process.execPath, [path.join(this.bin, 'node_modules', '@rigour-labs', 'cli', 'dist', 'bin.js'), ...args], { cwd: this.work, env: this.env() });
    }

    driver(session, more = {}) {
        return new Driver({ tool: this.tool, cwd: this.work, env: this.env(), session, ...more });
    }

    async prepare() {
        await this.git('init', '-q', '-b', 'main');
        for (const [name, value] of [['user.name', 'Pat'], ['user.email', 'pat@example.com'], ['commit.gpgsign', 'false'], ['core.autocrlf', 'false']]) await this.git('config', name, value);
        fs.appendFileSync(path.join(this.repo, '.git', 'info', 'exclude'), 'node_modules\n');
        await this.commit('the parcel counter', { ...PROJECTS[this.lang].base, ...this.spec.files });
        if (this.withRigour) await this.installRigour();
        const work = this.work;
        this.work = this.repo;
        if (this.job.corrected) await this.yesterday();
        if (this.spec.habit && this.withRigour) await this.person('habit', { about: this.spec.habit });
        this.work = work;
        await this.branch();
        if (this.spec.plan && this.withRigour) await this.person('approve', { text: this.spec.plan });
        if (this.spec.round) await this.roundOne(this.spec.round);
        this.start = await filesOf(this.work);
        this.startCommit = (await must('git', ['rev-parse', 'HEAD'], { cwd: this.work, env: gitEnv() })).trim();
        /** How much of Rigour's log is history: what follows is the session's. */
        this.logged = readLog(this.hookLog).length;
        return this;
    }

    async installRigour() {
        installRecorder([this.bin, this.repo, ...(this.work === this.repo ? [] : [this.work])], { real: this.rigour.cli, version: this.rigour.version, env: this.rigourEnv(), log: this.hookLog, commands: path.join(this.state, 'commands.jsonl') });
        installCommand(this.bin);
        for (const args of [['hooks', 'init', '--tool', this.tool, '--block', '--brief'], ['index']]) {
            const ran = await run(process.execPath, [this.rigour.cli, ...args], { cwd: this.repo, env: this.env() });
            if (ran.code !== 0) throw new Error(`rigour ${args[0]} failed: ${(ran.err || ran.out).slice(0, 1500)}`);
        }
        await this.commit('rigour for everyone who works here');
    }

    /** An agent's work, put right by a person: with Rigour its hooks see both, an agent words the rule and the person says yes to it. */
    async yesterday() {
        const { file, wrote, fixed } = CORRECTION[this.lang];
        const [first, second] = CORRECTION.commits;
        if (!this.withRigour) {
            await this.commit(first, { [file]: wrote });
            return this.commit(second, { [file]: fixed });
        }
        const agent = this.driver('yesterday');
        await agent.write(file, wrote);
        await this.commit(first);
        await this.commit(second, { [file]: fixed });
        const asked = await agent.stop();
        const key = /edit-[0-9a-f]{12}/.exec(asked)?.[0];
        if (!key) throw new Error(`Rigour did not notice yesterday's correction: ${asked || 'it said nothing'}`);
        await agent.rigour(['learn-reviews', '--word', key, '--as', CORRECTION.rule]);
        const question = (await this.person('open')).find(open => open.key === key);
        if (!question) throw new Error('Rigour did not ask the person about yesterday\'s correction.');
        return this.person('answer', { id: question.id, answer: 'yes' });
    }

    async branch() {
        const name = this.job.branch;
        if (!this.job.worktree) return this.git('switch', '-q', '-c', name);
        const kept = path.join(this.work, 'node_modules');
        const aside = path.join(this.root, 'tree-modules');
        if (fs.existsSync(kept)) { // git makes a worktree only in an empty folder
            fs.renameSync(kept, aside);
            fs.rmdirSync(this.work);
        }
        await this.git('worktree', 'add', '-q', '-b', name, this.work);
        if (fs.existsSync(aside)) fs.renameSync(aside, kept);
    }

    /** The planned work itself, done and committed before the session starts. */
    async roundOne({ commit, edits, list }) {
        if (this.withRigour) {
            const agent = this.driver('round-1');
            for (const [file, text] of Object.entries(edits)) if (!await agent.write(file, text)) throw new Error(`Rigour refused ${file} in the round before, which the plan has.`);
            const listed = await agent.rigour(['plan', 'behaviours', '-'], JSON.stringify(list));
            const held = await agent.stop();
            if (listed.code !== 0 || held) throw new Error(`Rigour did not let the round before finish: ${listed.err}${held}`);
        }
        await this.commit(commit, edits);
    }
}
