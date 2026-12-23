/** A vague must rule on its way to one that can be checked: asked about, worded, answered by a person, changed in its file. */
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { answerQuestion } from '../person/answer.js';
import { openQuestions } from '../person/questions.js';
import { captureHumanEdits, recordAgentWrites } from '../review-learning/human-edits.js';
import { readAllRepoRules } from '../review-learning/repo-rules.js';
import { diffFromGit } from '../review/git-diff.js';
import { droppedRules } from './rule-check.js';
import { callJudgment, mayAskWording, proposeWording, ruleWordingRequest, wordingAsk } from './rule-wording.js';
import { howChecked } from './rule-words.js';

const VAGUE = 'Background jobs must be safe to run twice.';
const CLEAR = 'Every background job in `src/jobs/` must take `withLock()`, so that it is safe to run twice.';
const RULES = `# Working here\n\n- ${VAGUE}\n- Never be rude to a customer in a message.\n- Every page must have a title that says where you are.\n- Prefer a small function to a long one, in every file.\n`;
const pat = { by: 'pat@team.dev', via: 'terminal' as const };

let repo: string;
const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
const write = (rel: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), body);
};
const read = (rel: string) => fs.readFileSync(path.join(repo, rel), 'utf8');
const idOf = (words: string) => readAllRepoRules(repo).find(r => r.text.includes(words))!.id;
const answer = (id: string, said: 'yes' | 'no') => answerQuestion(repo, id, { answer: said, ...pat });
const commit = (message: string) => { git('add', '-A'); git('commit', '-qm', message); };

beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'rule-wording-'));
    git('init', '-q', '-b', 'main');
    for (const [key, value] of [['user.email', 'ana@team.dev'], ['user.name', 'Ana'], ['commit.gpgsign', 'false'], ['core.autocrlf', 'false']]) git('config', key, value);
    write('AGENTS.md', RULES);
    write('src/lock.ts', 'export async function withLock(run: () => Promise<void>) {\n  await run();\n}\n');
    write('src/jobs/mail.ts', 'export const mail = () => withLock(async () => {});\n');
    commit('init');
});
afterEach(() => {
    vi.useRealTimers();
    fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('a wording an agent proposes', () => {
    it('is shown to the person beside the old one, with what it names and what it would have met', () => {
        write('src/jobs/report.ts', 'export const report = () => {};\n');
        commit('a job');
        const question = proposeWording(repo, idOf('safe to run'), CLEAR);
        expect(question).toMatchObject({ kind: 'wording', proposal: CLEAR, data: { file: 'AGENTS.md', line: 3, old: VAGUE } });
        expect(question.ask).toContain(CLEAR);
        expect(question.evidence).toEqual([
            `It says now: "${VAGUE}"`,
            expect.stringMatching(/`src\/jobs\/` \(2 files\), `withLock\(\)` \(used in 2 files\): an agent whose change touches that is asked/),
            'In the last 1 commit it would have been asked about 1 time.',
        ]);
    });

    it('says what a ban by name would have caught', () => {
        write('src/web.ts', 'console.log("up");\n');
        commit('noise');
        const { evidence } = proposeWording(repo, idOf('rude'), 'Never use `console.log()`: a customer reads it.');
        expect(evidence.join('\n')).toMatch(/`console\.log\(\)` \(used in 1 file now\): an added line that uses `console\.log\(\)` stops the work/);
        expect(evidence.join('\n')).toContain('In the last 1 commit it would have been broken 1 time.');
        const never = proposeWording(repo, idOf('Every page'), 'Never use `document.write()`: it leaves a page with no title.');
        expect(never.evidence.join('\n')).toContain('(used in 0 files now)');
    });

    it('is refused when it is no better, weaker, or about what is not there', () => {
        const id = idOf('safe to run');
        const refused = (text: string) => {
            try {
                proposeWording(repo, id, text);
                return '';
            } catch (error) {
                return (error as Error).message;
            }
        };
        expect(refused(VAGUE)).toMatch(/the rule as it is/);
        expect(refused('Background jobs must be idempotent whenever they run.')).toMatch(/still names nothing/);
        expect(refused('Every background job must take  before it runs.')).toMatch(/single quotes/); // a shell took the backticks
        expect(refused('Background jobs in `src/jobs/` take `withLock()`.')).toMatch(/keep its must/);
        expect(refused('Background jobs in `src/jobs/` should be safe and must be tested.')).toMatch(/"should" makes the rule weaker/);
        expect(refused('Every job in `src/tasks/` must be safe to run twice.')).toMatch(/`src\/tasks\/` is no file or folder here/);
        expect(refused('Every job in `src/jobs/` must take `withMutex()`.')).toMatch(/`withMutex\(\)` is in no code file here/);
        expect(refused(`${CLEAR} ${'It matters. '.repeat(40)}`)).toMatch(/adds more than 300/);
        expect(refused(`${CLEAR}\u200b`)).toMatch(/nobody can see/);
        expect(refused(`- ${CLEAR}`)).toMatch(/one rule/);
        expect(openQuestions(repo)).toEqual([]);
    });

    it('says so when it orders more or less than the old one, and leaves that to the person', () => {
        const { evidence } = proposeWording(repo, idOf('safe to run'), `${CLEAR} Never read before it.`);
        expect(evidence).toContain('It gives 2 orders where the old one gives 1: read both.');
    });

    it('counts a pattern as it is read, by the folder before the star, and refuses one that matches nothing', () => {
        const id = idOf('safe to run');
        expect(() => proposeWording(repo, id, 'Every job in `src/**/tasks/` must be safe to run twice.')).toThrow(/no file or folder here/);
        expect(() => proposeWording(repo, id, 'Every job in `src/**/*.job.ts` must be safe to run twice.')).toThrow(/no file or folder here/);
        expect(proposeWording(repo, id, 'Every job in `src/**/jobs/` must be safe to run twice.').evidence[1]).toContain('`src/**/jobs/` (2 files)');
    });

    it('is one per rule: a second cannot take the place of what the person was shown, and a no is final', () => {
        const id = idOf('safe to run');
        const question = proposeWording(repo, id, CLEAR);
        expect(() => proposeWording(repo, id, 'Every job in `src/` must be safe to run twice.')).toThrow(/waits for a person/);
        answer(question.id, 'no');
        expect(read('AGENTS.md')).toBe(RULES);
        expect(() => proposeWording(repo, id, CLEAR)).toThrow(/A person has answered/);
    });

    it('is only for a must rule that names nothing', () => {
        expect(() => proposeWording(repo, idOf('Prefer a small'), 'Never write a function over 40 lines in `src/`.')).toThrow(/needs no other wording/);
        expect(() => proposeWording(repo, 'ffffffffff', CLEAR)).toThrow(/No rule/);
    });

    it('looks names up where a folder\'s own rules file applies', () => {
        write('web/AGENTS.md', '- Pages must never show a raw error to anyone.\n');
        write('web/page.ts', 'export const showError = () => {};\n');
        commit('web');
        const id = idOf('raw error');
        expect(() => proposeWording(repo, id, 'Pages must never show a raw error: use `withLock()`.')).toThrow(/in no code file in web\//);
        expect(proposeWording(repo, id, 'Pages must never show a raw error: use `showError()`.').evidence[1]).toContain('(used in 1 file)');
    });
});

describe('a person\'s yes', () => {
    it('changes that rule in its file, uncommitted, and the new one is checked from then on', () => {
        const old = idOf('safe to run');
        const { did } = answer(proposeWording(repo, old, CLEAR).id, 'yes');
        expect(read('AGENTS.md')).toBe(RULES.replace(VAGUE, CLEAR));
        expect(git('status', '--porcelain')).toBe(' M AGENTS.md\n');
        expect(did).toMatch(/^AGENTS\.md:3 says it now\..*not committed/);
        expect(howChecked(readAllRepoRules(repo).find(r => r.line === 3)!)).toBe('agent');
        // Not the change taking a rule out: a person had it reworded. One an agent reworded is still named.
        expect(droppedRules(repo, diffFromGit(repo))).toEqual([]);
        write('AGENTS.md', read('AGENTS.md').replace('Never be rude to a customer in a message.', 'Be nice.'));
        expect(droppedRules(repo, diffFromGit(repo)).map(r => r.text)).toEqual(['Never be rude to a customer in a message.']);
        write('AGENTS.md', RULES.replace(`- ${VAGUE}\n`, ''));
        expect(droppedRules(repo, diffFromGit(repo)).map(r => r.text)).toEqual([VAGUE]);
    });

    it('changes nothing when the rule was changed meanwhile, says so, and is not asked about again as it was', () => {
        const { id } = proposeWording(repo, idOf('safe to run'), CLEAR);
        const edited = RULES.replace('run twice', 'run three times');
        write('AGENTS.md', edited);
        expect(() => answer(id, 'yes')).toThrow(/no longer says .* withdrawn/);
        expect(read('AGENTS.md')).toBe(edited);
        expect(openQuestions(repo)).toEqual([]);
    });

    it('is not taken for a person\'s correction of what an agent wrote in that file', () => {
        const { id } = proposeWording(repo, idOf('safe to run'), CLEAR);
        recordAgentWrites(repo, ['AGENTS.md']);
        answer(id, 'yes');
        expect(captureHumanEdits(repo)).toBe(0);
    });

    it('names a copy that keeps the old words', () => {
        write('CLAUDE.md', RULES);
        commit('a copy');
        expect(answer(proposeWording(repo, idOf('safe to run'), CLEAR).id, 'yes').did).toContain('CLAUDE.md:3 still has the old words.');
    });

    it.skipIf(process.platform === 'win32')('writes through a link inside the repository, and leaves a file it does not own alone', () => {
        fs.mkdirSync(path.join(repo, 'docs'));
        fs.renameSync(path.join(repo, 'AGENTS.md'), path.join(repo, 'docs/rules.md'));
        fs.symlinkSync('docs/rules.md', path.join(repo, 'AGENTS.md'));
        commit('link');
        answer(proposeWording(repo, idOf('safe to run'), CLEAR).id, 'yes');
        expect(fs.lstatSync(path.join(repo, 'AGENTS.md')).isSymbolicLink()).toBe(true);
        expect(read('docs/rules.md')).toContain(CLEAR);

        const outside = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rule-wording-out-')), 'mine.md');
        fs.writeFileSync(outside, '- Every answer must be kind to whoever reads it.\n');
        fs.symlinkSync(outside, path.join(repo, 'REVIEW.md'));
        expect(() => proposeWording(repo, idOf('kind'), CLEAR)).toThrow(/outside this repository/);
    });

    it('refuses a file git does not track, and a generated one', () => {
        write('CLAUDE.md', '- Every answer must be kind to whoever reads it.\n');
        expect(() => proposeWording(repo, idOf('kind'), CLEAR)).toThrow(/git does not track CLAUDE\.md/);
        write('CLAUDE.md', '<!-- @generated -->\n\n- Every answer must be kind to whoever reads it.\n');
        commit('generated');
        expect(() => proposeWording(repo, idOf('kind'), CLEAR)).toThrow(/is generated/);
        // A rule about generated files does not make its own file one.
        write('CLAUDE.md', '- `src/web/` is auto-generated: do not edit it.\n- Every answer must be kind to whoever reads it.\n');
        expect(proposeWording(repo, idOf('kind'), CLEAR).kind).toBe('wording');
    });
});

describe('bringing a rule up', () => {
    const change = () => {
        write('src/jobs/background.ts', 'export const runBackgroundJobs = () => {};\n');
        return diffFromGit(repo);
    };

    it('asks about a rule the change shares words with, once, one a day, and not while one waits', () => {
        vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-23T10:00:00Z') });
        const request = ruleWordingRequest(repo, 's1', change());
        expect(request).toContain(`[${idOf('safe to run')}] AGENTS.md:3: ${VAGUE}`);
        expect(request).toContain('--judgment');
        vi.setSystemTime(new Date('2026-12-23T20:00:00Z'));
        expect(mayAskWording(repo, 's2')).toBe(false);
        vi.setSystemTime(new Date('2026-12-24T11:00:00Z'));
        expect(mayAskWording(repo, 's1')).toBe(false); // the session had its one
        expect(mayAskWording(repo, 's2')).toBe(true);
        expect(ruleWordingRequest(repo, 's2', change())).toBe(''); // the same rule is not brought up twice, and no other is about this
        proposeWording(repo, idOf('safe to run'), CLEAR);
        expect(mayAskWording(repo, 's2')).toBe(false);
        write('AGENTS.md', RULES.replace('run twice', 'run three times'));
        expect(mayAskWording(repo, 's2')).toBe(true); // what waited was about words that are gone
        expect(openQuestions(repo)).toEqual([]);
    });

    it('leaves out what the change has nothing to do with, and takes a touched folder\'s own rule', () => {
        write('src/other.ts', 'export const x = 1;\n');
        expect(ruleWordingRequest(repo, 's1', diffFromGit(repo))).toBe('');
        write('src/other/AGENTS.md', '- Everything here must read well to a newcomer.\n');
        commit('rules for a folder');
        write('src/other/x.ts', 'export const y = 1;\n');
        expect(ruleWordingRequest(repo, 's1', diffFromGit(repo))).toContain('src/other/AGENTS.md:1');
    });

    it('takes "this is judgment" for an answer, with its reason, and a person can still have it worded', () => {
        const id = idOf('safe to run');
        expect(() => callJudgment(repo, id, 'no')).toThrow(/few words why/);
        callJudgment(repo, id, 'it depends on what each job does');
        expect(ruleWordingRequest(repo, 's1', change())).toBe('');
        expect(wordingAsk(repo, id)).toContain(VAGUE);
        expect(proposeWording(repo, id, CLEAR).kind).toBe('wording');
    });
});
