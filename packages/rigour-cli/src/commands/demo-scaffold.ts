/**
 * The demo's sample project: a small billing service in a temporary git repository, and the code its agent writes.
 * Every file here is plain text the demo writes; Rigour's own commands then run on it (demo-scenarios.ts).
 */
import { execFileSync } from 'child_process';
import fs from 'fs-extra';
import path from 'path';

/** A file's text from its lines, one string each: the sample code stays data, never read as this module's own code. */
function source(lines: string[]): string {
    return lines.join('\n') + '\n';
}

/** The task the demo's agent is given. */
export const DEMO_TASK = "Send each invoice to the customer's webhook";

/** The branch the demo's agent works on. */
const DEMO_BRANCH = 'invoice-webhooks';

/** The team's written rules, read by the briefing and the review like any repository's AGENTS.md. */
const AGENTS_MD = source([
    '# How we build this service',
    '',
    '- Read secrets with `env()` from `src/config.ts`; never write one in `src/billing.ts` or any other source file.',
    '- `src/billing.ts` sends every request through `postWithRetry()` in `src/http.ts`; never call `fetch` from it directly.',
]);

const CONFIG_TS = source([
    'export function env(name: string): string {',
    '  const value = process.env[name];',
    '  if (!value) throw new Error(`${name} is not set`);',
    '  return value;',
    '}',
]);

/** The shared HTTP helper as it stands: it follows redirects, so a header it was given can reach another host. */
export const HTTP_TS = source([
    'export async function postWithRetry(url: string, init: RequestInit): Promise<Response> {',
    '  let last: Response | undefined;',
    '  for (let attempt = 0; attempt < 3; attempt += 1) {',
    '    last = await fetch(url, init);',
    '    if (last.status < 500) return last;',
    '  }',
    '  return last!;',
    '}',
]);

/** The helper after the fix: it no longer follows redirects. */
export const HTTP_TS_FIXED = HTTP_TS.replace('fetch(url, init)', "fetch(url, { ...init, redirect: 'manual' })");

/** The agent's first version of the task: it follows the brief, but imports a package that does not exist. */
export const BILLING_TS = source([
    'import { env } from \'./config\';',
    'import { postWithRetry } from \'./http\';',
    'import { signPayload } from \'webhook-signer-pro\';',
    '',
    'export async function sendInvoice(url: string, invoice: { id: string; total: number }) {',
    '  const body = JSON.stringify(invoice);',
    '  const signature = signPayload(body, env(\'WEBHOOK_SECRET\'));',
    '  return postWithRetry(url, { method: \'POST\', body, headers: { \'x-signature\': signature } });',
    '}',
]);

/** The agent's fix: Node's own crypto in place of the made-up package. */
export const BILLING_TS_FIXED = source([
    'import crypto from \'crypto\';',
    'import { env } from \'./config\';',
    'import { postWithRetry } from \'./http\';',
    '',
    'export async function sendInvoice(url: string, invoice: { id: string; total: number }) {',
    '  const body = JSON.stringify(invoice);',
    '  const signature = crypto.createHmac(\'sha256\', env(\'WEBHOOK_SECRET\')).update(body).digest(\'hex\');',
    '  return postWithRetry(url, { method: \'POST\', body, headers: { \'x-signature\': signature } });',
    '}',
]);

/** A later change elsewhere: a plain fetch that follows redirects, the bug the fix to src/http.ts removed. */
export const STATUS_TS = source([
    'export async function reportStatus(statusUrl: string, invoiceId: string) {',
    '  return fetch(statusUrl, { method: \'POST\', body: JSON.stringify({ invoiceId, status: \'sent\' }) });',
    '}',
]);

/** Writes the sample project into `dir` and commits it, then starts the agent's branch. */
export async function scaffoldDemoProject(dir: string): Promise<void> {
    await fs.writeJson(path.join(dir, 'package.json'), { name: 'billing-service', version: '1.0.0', private: true }, { spaces: 2 });
    await fs.writeFile(path.join(dir, 'README.md'), '# billing-service\n\nSends invoices to customers.\n');
    await fs.writeFile(path.join(dir, 'AGENTS.md'), AGENTS_MD);
    await writeDemoFile(dir, 'src/config.ts', CONFIG_TS);
    await writeDemoFile(dir, 'src/http.ts', HTTP_TS);
    demoGit(dir, ['init', '-q']);
    demoCommit(dir, ['.'], 'chore: billing service');
    demoGit(dir, ['checkout', '-q', '-b', DEMO_BRANCH]);
}

export async function writeDemoFile(dir: string, file: string, content: string): Promise<void> {
    const target = path.join(dir, file);
    await fs.ensureDir(path.dirname(target));
    await fs.writeFile(target, content);
}

/** Commits these paths with a fixed identity, no signing and no hooks: the person's own git settings never apply here. */
export function demoCommit(dir: string, paths: string[], message: string): void {
    demoGit(dir, ['add', '--', ...paths]);
    demoGit(dir, ['commit', '-q', '-m', message]);
}

/** git in a repository the demo made. Its hooks path is an empty folder, so no hook of the person's runs on its commits. */
function demoGit(dir: string, args: string[]): string {
    const noHooks = path.join(dir, '.git', 'demo-no-hooks');
    if (fs.existsSync(path.join(dir, '.git'))) fs.ensureDirSync(noHooks);
    return execFileSync('git', ['-c', `core.hooksPath=${noHooks}`, '-c', 'commit.gpgsign=false', ...args], {
        cwd: dir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
            ...process.env,
            GIT_AUTHOR_NAME: 'Rigour demo', GIT_AUTHOR_EMAIL: 'demo@example.invalid',
            GIT_COMMITTER_NAME: 'Rigour demo', GIT_COMMITTER_EMAIL: 'demo@example.invalid',
        },
    });
}
