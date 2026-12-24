import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { beforeEach, describe, expect, it } from 'vitest';
import { readAgentEvent } from './event.js';
import { atMoment } from './moments.js';
import { PARTS } from './parts.js';
import { reviewedBy } from './review-prompt.js';

let repo: string;
const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.email=p@x.y', '-c', 'user.name=P', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
};
const LOCK = 'must take `withLock()`';
const CENTS = 'must be integer cents';

beforeEach(() => {
    repo = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'review-prompt-')));
    git('init', '-q', '-b', 'main');
    write('AGENTS.md', '- Every job in `src/jobs/` must take `withLock()` before its first read.\n');
    write('services/billing/AGENTS.md', '- Every amount in `services/billing/` must be integer cents via `toCents()`.\n');
    write('src/jobs/email.ts', 'export async function emailJob() {}\n');
    write('services/billing/charge.ts', 'export const charge = 1;\n');
    git('add', '-A');
    git('commit', '-qm', 'init');
    git('checkout', '-qb', 'feat/email');
    write('src/jobs/email.ts', 'export async function emailJob() { return 1; }\n');
    git('commit', '-qam', 'the job answers');
    write('.git/lessons.json', JSON.stringify({ version: 1, lessons: [{ id: 'l1', text: 'Return the ids that failed from a job.', file: 'src/jobs/email.ts', symbols: ['emailJob'], state: 'verified', evidence: [{ kind: 'accepted', pr: 4, comment: 'c', author: 'pat', source: 'person' }], createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' }] }));
    process.env.RIGOUR_REVIEW_LESSONS = path.join(repo, '.git', 'lessons.json');
    return () => { delete process.env.RIGOUR_REVIEW_LESSONS; };
});

async function told(tool: 'claude' | 'codex', event: Record<string, unknown>): Promise<string> {
    const say = await atMoment(readAgentEvent(JSON.stringify({ session_id: 's', cwd: repo, permission_mode: 'default', ...event }), '/', tool)!, PARTS);
    return (say.context ?? []).join('\n');
}
const prompt = (tool: 'claude' | 'codex', text: string) => told(tool, { hook_event_name: 'UserPromptSubmit', prompt: text });
const helper = () => told('claude', { hook_event_name: 'SubagentStart', agent_id: 'a1', agent_type: 'general-purpose' });
/** As Codex writes them for its own reviewer. */
const againstMain = () => `Review the code changes against the base branch 'main'. The merge base commit for this comparison is ${git('rev-parse', 'main')}. Run \`git diff ${git('rev-parse', 'main')}\` to inspect the changes relative to main. Provide prioritized, actionable findings.`;
const ofCommit = (sha: string) => `Review the code changes introduced by commit ${sha} ("the job answers"). Provide prioritized, actionable findings.`;

describe("an agent's own review", () => {
    it("in Codex is told the rules and lessons for the change, also in a session that was briefed already", async () => {
        await prompt('codex', 'make the email job answer, in src/jobs/email.ts');
        for (const asked of [againstMain(), ofCommit(git('rev-parse', 'HEAD'))]) {
            const said = await prompt('codex', asked);
            expect(said).toContain('Rigour, for this review: what this team holds the changed file to.');
            expect(said).toContain(`[must] Every job in \`src/jobs/\` ${LOCK}`);
            expect(said).toContain('Return the ids that failed from a job.');
            expect(said).toContain('PR #4');
            expect(said).not.toContain(CENTS);
        }
    });

    it('in Claude Code reaches the helper that reviews, until the next prompt', async () => {
        expect(await prompt('claude', '/code-review high --include-nits')).toContain('for this review');
        const said = await helper();
        expect(said).toContain('for this review');
        expect(said).toContain('Return the ids that failed from a job.');
        await prompt('claude', 'thanks');
        const after = await helper();
        expect(after).toContain('for your part of this task');
        expect(after).not.toContain('Return the ids');
    });

    it('of uncommitted work, some commits or one folder is told about those files only', async () => {
        write('services/billing/charge.ts', 'export const charge = 2.5;\n');
        expect(await prompt('codex', 'Review the current code changes (staged, unstaged, and untracked files) and provide prioritized findings.')).toContain(CENTS);
        const commits = await prompt('claude', '/review main..HEAD');
        expect(commits).toContain(LOCK);
        expect(commits).not.toContain(CENTS);
        const folder = await prompt('claude', '/code-review services/billing');
        expect(folder).toContain(CENTS);
        expect(folder).not.toContain(LOCK);
    });

    it('is not taken for the task: the session keeps what it was told', async () => {
        await prompt('claude', 'make the email job answer, in src/jobs/email.ts');
        await prompt('claude', '/code-review');
        expect(await prompt('claude', 'go on')).toBe('');
    });

    it('is nothing else a person types, and never git options', () => {
        const none = (tool: 'claude' | 'codex' | 'cursor', text: string) => expect(reviewedBy(tool, text, repo), text).toBeUndefined();
        for (const text of ['/code-review ultra', '/code-review 1234', '/code-review feature/other', '/code-review --max-findings all 12', '/reviewer', 'review the code', '/code-review ../elsewhere', '/plan add a review']) none('claude', text);
        for (const text of ['Review the code changes', 'please review the current code changes', '/review']) none('codex', text);
        none('cursor', '/code-review');
        expect(reviewedBy('claude', '/code-review --output=x..y', repo)).toMatchObject({ mode: 'base' }); // an option, whatever is in it
    });
});
