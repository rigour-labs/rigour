/**
 * What an agent answered about a written rule its words alone cannot settle. The agent that wrote the change is asked,
 * so the answer is its own word and is always shown as that ("the agent says"), never as the rule having been checked.
 * It has to point at the change: a quoted line Rigour finds in the files the question was about. An answer covers those
 * files as they are; editing one asks again. Kept outside the repository, like the stop hook's own counts.
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { withFileLock, writeJsonAtomic } from '../utils/file-lock.js';
import { assertOwnRepository, repositoryTop } from '../utils/profile.js';
import { repoStateDir } from '../utils/user-state.js';

const FILE = 'rule-answers.json';
const KEPT = 300;
const MIN_QUOTE = 8;
const MIN_NOTE = 10;

export type RuleVerdict = 'kept' | 'broken' | 'not-applicable';
export const RULE_VERDICTS: readonly RuleVerdict[] = ['kept', 'broken', 'not-applicable'];

/** A question put to the agent: a rule, and the changed files it is about. */
export interface RuleQuestion { rule: string; text: string; source: string; files: string[] }

export interface RuleAnswer {
    rule: string;
    verdict: RuleVerdict;
    /** Each file the question was about, with what it held when answered. */
    files: Record<string, string>;
    /** The line quoted, where Rigour found it. */
    file?: string;
    line?: number;
    quote?: string;
    note: string;
    at: string;
}

interface Store { questions: RuleQuestion[]; answers: RuleAnswer[] }

/** Per checkout, not per repository: an answer is about the files as this working tree has them. */
const storeFile = (cwd: string) => path.join(repoStateDir(repositoryTop(cwd) ?? cwd), FILE);

function readStore(cwd: string): Store {
    try {
        const read = JSON.parse(fs.readFileSync(storeFile(cwd), 'utf8'));
        return { questions: Array.isArray(read?.questions) ? read.questions : [], answers: Array.isArray(read?.answers) ? read.answers : [] };
    } catch {
        return { questions: [], answers: [] };
    }
}

function updateStore(cwd: string, change: (store: Store) => void): void {
    const file = storeFile(cwd);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    withFileLock(file, 'the answers about rules', () => {
        const store = readStore(cwd);
        change(store);
        writeJsonAtomic(file, { questions: store.questions.slice(-KEPT), answers: store.answers.slice(-KEPT) }, 0o600);
    });
}

function contentHash(cwd: string, file: string): string {
    try {
        return crypto.createHash('sha256').update(fs.readFileSync(path.join(cwd, file))).digest('hex').slice(0, 16);
    } catch {
        return 'gone';
    }
}

/** The questions open now, for the answer that comes back to them. */
export function rememberQuestions(cwd: string, questions: RuleQuestion[]): void {
    if (questions.length === 0 || !assertOwnRepository(cwd)) return;
    const asked = new Set(questions.map(q => q.rule));
    updateStore(cwd, store => { store.questions = [...store.questions.filter(q => !asked.has(q.rule)), ...questions]; });
}

/** Finds the answers that still hold: one per rule, about these files exactly as they are now. */
export function answersFor(cwd: string): (rule: string, files: string[]) => RuleAnswer | undefined {
    const { answers } = readStore(cwd);
    const hashes = new Map<string, string>();
    const now = (file: string) => hashes.get(file) ?? (hashes.set(file, contentHash(cwd, file)), hashes.get(file)!);
    return (rule, files) => answers.findLast(a => a.rule === rule && files.every(file => a.files[file] === now(file)));
}

/** The line of `files` that holds `quote`, spacing aside. */
function findQuote(cwd: string, files: string[], quote: string): { file: string; line: number } | undefined {
    const plain = (text: string) => text.replace(/\s+/g, ' ').trim();
    const wanted = plain(quote);
    for (const file of files) {
        let lines: string[];
        try {
            lines = fs.readFileSync(path.join(cwd, file), 'utf8').split('\n');
        } catch {
            continue;
        }
        const at = lines.findIndex(line => plain(line).includes(wanted));
        if (at >= 0) return { file, line: at + 1 };
    }
    return undefined;
}

export interface GivenAnswer { rule: string; verdict: string; quote?: string; note?: string }

/** Records an agent's answer, or throws what is missing from it. */
export function answerRule(cwd: string, given: GivenAnswer): RuleAnswer {
    const question = readStore(cwd).questions.find(q => q.rule === given.rule);
    if (!question) throw new Error(`No question is open about rule ${given.rule}: Rigour asks when a change touches what a rule names.`);
    if (!RULE_VERDICTS.includes(given.verdict as RuleVerdict)) throw new Error(`The verdict is one of ${RULE_VERDICTS.join(', ')}.`);
    const verdict = given.verdict as RuleVerdict;
    const note = (given.note ?? '').trim();
    if (note.length < MIN_NOTE) throw new Error('Say in the note what you checked, or why the rule does not apply.');
    const quote = (given.quote ?? '').trim();
    if (verdict !== 'not-applicable' && quote.length < MIN_QUOTE) throw new Error(`Quote the line that shows it (at least ${MIN_QUOTE} characters), copied from ${question.files.join(', ')}.`);
    const found = quote ? findQuote(cwd, question.files, quote) : undefined;
    if (quote && !found) throw new Error(`That quote is on no line of ${question.files.join(', ')}. Copy one line as it is in the file.`);
    const answer: RuleAnswer = {
        rule: given.rule, verdict, note, at: new Date().toISOString(),
        files: Object.fromEntries(question.files.map(file => [file, contentHash(cwd, file)])),
        ...(found ? { ...found, quote } : {}),
    };
    updateStore(cwd, store => { store.answers = [...store.answers.filter(a => a.rule !== given.rule), answer]; });
    return answer;
}
