/**
 * A must rule nothing can check, from an agent's calm finish to a rule that holds the next change: the request, the
 * agent's wording, the person's answer in the chat, and the finish that now stops a break of it.
 */
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openQuestions } from '@rigour-labs/core';
import { readAgentEvent } from '../agents/event.js';
import { takeAnswer } from '../agents/person-part.js';
import { hooksStopCommand } from './hooks-stop.js';
import { setReportOnlyHere } from './report-only.js';
import { listRules, rulesCommand, rulesWordCommand } from './rules.js';

const VAGUE = 'Customer messages must never hold internal details.';
const CLEAR = 'Customer messages must never hold internal details: every message in `src/messages/` must go through `publicText()`.';
const BAN = 'Never use `console.log()`: internal details end up in customer logs.';
const SLOW = process.platform === 'win32' ? 120_000 : 45_000; // several whole reviews and git processes

let root: string;
let repo: string;
let exitCode: typeof process.exitCode;
const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
const write = (rel: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), body);
};
/** The agent finishes: what it is told, and what the person alone is shown. */
async function finish(session = 's1'): Promise<{ reason?: string; systemMessage?: string }> {
    const out = await hooksStopCommand('claude', JSON.stringify({ cwd: repo, session_id: session }), '/');
    return out ? JSON.parse(out) : {};
}
const idOf = (words: string) => listRules(repo).find(r => r.text.includes(words))!.id;
function printed(run: () => void): string {
    const said: string[] = [];
    const spies = (['log', 'error'] as const).map(name => vi.spyOn(console, name).mockImplementation((...line) => { said.push(line.join(' ')); }));
    run();
    spies.forEach(spy => spy.mockRestore());
    return said.join('\n');
}

beforeEach(() => {
    exitCode = process.exitCode;
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'rule-wording-cli-'));
    vi.stubEnv('RIGOUR_HOME', path.join(root, 'home'));
    repo = path.join(root, 'repo');
    fs.mkdirSync(repo);
    git('init', '-q', '-b', 'main');
    for (const [key, value] of [['user.email', 'ana@team.dev'], ['user.name', 'Ana'], ['commit.gpgsign', 'false'], ['core.autocrlf', 'false']]) git('config', key, value);
    write('rigour.yml', 'version: 1\n');
    write('.gitignore', '.rigour/\n');
    write('AGENTS.md', `# Working here\n\n- ${VAGUE}\n`);
    write('src/messages/text.ts', 'export function publicText(text: string): string {\n  return text.trim();\n}\n');
    write('src/messages/customer.ts', "import { publicText } from './text.js';\n\nexport const hello = publicText('Hello');\n");
    git('add', '-A');
    git('commit', '-qm', 'init');
    git('switch', '-qc', 'feature');
});
afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    process.exitCode = exitCode;
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('a rule nothing can check, worded so that something can', () => {
    it('is asked for while a rule remains unchecked, answered by the person in the chat, and holds the next change', async () => {
        write('src/messages/customer-details.ts', "import { publicText } from './text.js';\n\nexport const thanks = publicText('Thank you');\n");
        git('add', '-A');
        git('commit', '-qm', 'thanks');
        const id = idOf('internal details');
        const asked = await finish();
        expect(asked.reason).toContain(`[${id}] AGENTS.md:3: ${VAGUE}`);
        expect(asked.reason).toContain(`rigour rules word ${id} --as`);

        const said = printed(() => rulesWordCommand(repo, id, { as: BAN }));
        expect(said).toContain('Only they can answer it');
        const { code } = openQuestions(repo)[0];
        expect(said).not.toContain(code); // an agent reads this
        const shown = await finish();
        expect(shown.reason).toContain('Not checked independently');
        expect(shown.reason).not.toContain(code);
        expect(shown.reason).not.toContain('rigour rules word');
        expect(shown.systemMessage).toContain(`yes ${code}`);
        expect(shown.systemMessage).toContain(VAGUE);
        expect(shown.systemMessage).toContain(BAN);

        const typed = readAgentEvent(JSON.stringify({ hook_event_name: 'UserPromptSubmit', cwd: repo, session_id: 's1', prompt: `yes ${code}` }), '/')!;
        expect((await takeAnswer(typed))?.context?.[0]).toContain('AGENTS.md:3 says it now.');
        expect(git('diff', '--unified=0', '--', 'AGENTS.md').split('@@').at(-1)).toBe(`\n-- ${VAGUE}\n+- ${BAN}\n`);

        write('src/messages/late.ts', "export function late(name: string): string {\n  console.log(name);\n  return name;\n}\n");
        const held = await finish('s2');
        expect(held.reason).toContain('src/messages/late.ts:2');
        expect(held.reason).toContain('Never use `console.log()`');
    }, SLOW);

    it('waits while the agent is held for something, in a team\'s report-only week, and where the team turned the questions off', async () => {
        const mail = (body: string) => write('src/messages/customer-details.ts', body);
        const team = (settings: string, branch: string) => {
            git('switch', '-q', 'main');
            write('rigour.yml', `version: 1\n${settings}`);
            git('commit', '-qam', branch);
            git('switch', '-qc', branch);
        };
        team('gates:\n  semantic_bugs:\n    enabled: true\n', 'held');
        mail("export async function notify(customer: string, signature: string) {\n  return fetch(customer, { method: 'POST', headers: { 'x-hook-signature': signature } });\n}\n");
        expect((await finish()).reason).toContain('attempt 1 of 3');
        for (let n = 0; n < 3; n++) expect((await finish()).reason ?? '').not.toContain('rigour rules word');
        mail("export const customerDetails = 'none';\n");
        team('gates:\n  team_rules:\n    ask_agent: false\n', 'no-questions');
        const quiet = await finish('s2');
        expect(quiet.reason).toContain('Not checked independently');
        expect(quiet.reason).not.toContain('rigour rules word');
        expect(quiet.reason).not.toContain('rigour rules answer');
        team('', 'as-before');
        setReportOnlyHere(repo, true, 'ana@team.dev');
        expect(await finish('s3')).toEqual({});
        setReportOnlyHere(repo, false);
        expect((await finish('s4')).reason).toContain('rigour rules word');
    }, SLOW);

    it('is listed for a person to start, and says where each stands', () => {
        const id = idOf('internal details');
        expect(printed(() => rulesCommand(repo, {}))).toContain(`ask your agent to run rigour rules word ${id}`);
        expect(printed(() => rulesWordCommand(repo, id, {}))).toContain(VAGUE);
        printed(() => rulesWordCommand(repo, id, { judgment: 'what counts as internal is for a reader' }));
        expect(printed(() => rulesCommand(repo, {}))).toContain('what counts as internal is for a reader');
        printed(() => rulesWordCommand(repo, id, { as: `${CLEAR}\n` }));
        expect(openQuestions(repo)[0]).toMatchObject({ kind: 'wording', proposal: CLEAR });
        expect(printed(() => rulesCommand(repo, {}))).toContain('waits for your yes or no: rigour answer');
        expect(printed(() => rulesWordCommand(repo, id, { as: CLEAR }))).toContain('waits for a person');
        expect(process.exitCode).toBe(1);
    });
});
