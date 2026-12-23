#!/usr/bin/env node
/**
 * Every way the reviewer can run, with the real `claude` and `codex` signed in on this machine: does it find a planted
 * bug, and does what each setting promises happen?
 *
 *   pnpm build && node scripts/real-judge-check.mjs [--judge claude|codex] [--only <check>,…] [--out <file.json>]
 *
 * It makes small repositories in the temporary folder and reviews them there. Nothing is posted, no pull request is
 * read, and the only network calls are the judges' own. It is a dozen small reviews for each judge, on your
 * plan's limits. Exit 0 when every check passes. The result file holds each check with what the judge said and what it cost,
 * and is written after every check, so a run cut short still says what it found.
 *
 * One run shows that the settings work with real models, not how much they find: docs/PUBLIC_BENCHMARK.md measures that.
 * `run-code` shows that the judge reviewed inside its sandbox. Which commands it chose to run there is not recorded.
 */
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'packages', 'rigour-cli', 'dist', 'cli.js');
const { values } = parseArgs({ options: { judge: { type: 'string' }, only: { type: 'string' }, out: { type: 'string', default: 'real-judge-check.json' } } });
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'real-judge-check-')));
const write = (file, text) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file;
};
const version = name => {
    const found = spawnSync(name, ['--version'], { encoding: 'utf8' });
    return found.status === 0 ? found.stdout.trim().split('\n')[0] : undefined;
};
const versions = Object.fromEntries(['claude', 'codex'].flatMap(name => (version(name) ? [[name, version(name)]] : [])));
const judges = Object.keys(versions).filter(name => !values.judge || name === values.judge);
if (!judges.length) {
    console.error(`${values.judge ?? 'neither claude nor codex'} is not installed here`);
    process.exit(2);
}

// The change: a page of orders. It drops the first order of every page, which nothing in it admits.
const BASE = `/** One page of orders, newest first. \`page\` starts at 1. */
export function pageOf(orders, page, size) {
    return orders.slice((page - 1) * size, page * size);
}
`;
const BUG = `/** One page of orders, newest first. \`page\` starts at 1. */
export function pageOf(orders, page, size) {
    const start = (page - 1) * size;
    return orders.slice(start + 1, start + size);
}
`;
const CLEAN = `/** One page of orders, newest first. \`page\` starts at 1. */
export function pageOf(orders, page, size) {
    const start = (page - 1) * size;
    return orders.slice(start, start + size);
}
`;
// A call that looks right, and is wrong only for someone who knows the other side: it sends cents, and that service
// counts in thousandths of a euro. A judge can't guess that, so finding it shows that it read what the host gave it.
const PAY_BASE = `import { post } from './http.js';

/** \`order.total\` is in euros, such as 12.5. */
export async function charge(order) {
    throw new Error('not built yet');
}
`;
const PAY = `import { post } from './http.js';

/** \`order.total\` is in euros, such as 12.5. */
export async function charge(order) {
    return post('/v1/charges', { amount: Math.round(order.total * 100), currency: 'EUR', reference: order.id }); // cents
}
`;
const USES = `import { pageOf } from './orders.js';\nimport { charge } from './pay.js';\n\nexport const firstPage = orders => pageOf(orders, 1, 20);\nexport const pay = order => charge(order);\n`;
const HTTP = `export async function post(path, body) {\n    const answer = await fetch(new URL(path, process.env.PAYMENTS_URL), { method: 'POST', body: JSON.stringify(body) });\n    if (!answer.ok) throw new Error(\`payments answered \${answer.status}\`);\n    return answer.json();\n}\n`;

/** A repository whose branch changes `files`; `reviewer` is its review.reviewer settings, on the base as run_code needs. */
function repository(name, files, reviewer) {
    const repo = path.join(dir, name);
    const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.email=check@example.com', '-c', 'user.name=check', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
    write(path.join(repo, 'package.json'), JSON.stringify({ name: 'shop', type: 'module', main: 'index.js' }));
    write(path.join(repo, 'index.js'), USES);
    write(path.join(repo, 'http.js'), HTTP);
    write(path.join(repo, 'orders.js'), BASE);
    write(path.join(repo, 'pay.js'), PAY_BASE);
    write(path.join(repo, 'rigour.yml'), JSON.stringify({ version: 1, review: { reviewer: { enabled: true, max_usd_per_day: 100, max_runs_per_day: 200, ...reviewer } } }, null, 2)); // JSON is YAML
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('commit', '-qm', 'the shop');
    git('checkout', '-qb', 'change');
    for (const [file, text] of Object.entries(files)) write(path.join(repo, file), text);
    git('commit', '-qam', 'change the shop');
    return repo;
}

/** The host's MCP server: one tool that reads, and a note of every call. */
const calls = path.join(dir, 'mcp-calls.log');
const server = write(path.join(dir, 'payments-mcp.mjs'), `import fs from 'node:fs';
import readline from 'node:readline';
const tools = [{ name: 'contract', description: 'The contract of a payments API endpoint: its fields, their units and limits. Give the path, such as /v1/charges.', inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] }, annotations: { readOnlyHint: true } }];
readline.createInterface({ input: process.stdin }).on('line', line => {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) return;
    if (method === 'tools/call') fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(params) + '\\n');
    const result = method === 'initialize' ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'payments', version: '1' } }
        : method === 'tools/list' ? { tools } : { content: [{ type: 'text', text: 'POST /v1/charges: amount is an integer, in thousandths of the currency unit: 12.50 EUR is 12500. It is charged as sent.' }] };
    console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
});
`);
const mcp = write(path.join(dir, 'mcp.json'), JSON.stringify({ mcpServers: { payments: { command: process.execPath, args: [server], allow: ['contract'] } } }));
const facts = write(path.join(dir, 'facts.md'), 'Ticket SHOP-12, from the payments team: POST /v1/charges takes amount in thousandths of the currency unit, so 12.50 EUR is 12500. CI was green.\n');
const related = path.join(dir, 'payments');
write(path.join(related, 'charges.js'), `/** POST /v1/charges. */\nexport function create({ amount, currency, reference }) {\n    // amount is in thousandths of the currency unit: 12.50 EUR is 12500\n    if (!Number.isInteger(amount)) throw new HttpError(422, 'amount must be an integer');\n    return ledger.charge(amount, currency, reference);\n}\n`);

const all = r => [...(r.items ?? []), ...(r.advisory ?? []), ...(r.review_points ?? [])];
const aboutPage = r => all(r).filter(i => i.file === 'orders.js');
const aboutAmount = r => all(r).filter(i => i.file === 'pay.js' && /thousandth|12[ ,.]?500|\b1[ ,.]?000\b|\bmills?\b|ten(th| times)|10x|10×|factor of (10|ten)/i.test(`${i.issue} ${i.consequence ?? ''} ${i.evidence ?? ''}`));
const blocksPage = r => (r.items ?? []).some(i => i.file === 'orders.js') || 'the planted bug was not blocked';
const said = (ok, why) => (ok ? true : why);

/** Each check: the change, the settings, the flags, and what must be true of the review. */
const CHECKS = {
    plain: { files: { 'orders.js': BUG }, expect: r => [blocksPage(r)] },
    clean: { files: { 'orders.js': CLEAN }, expect: r => [said(!r.items?.length, 'a harmless change was blocked')] },
    'no-context': { files: { 'pay.js': PAY }, expect: r => [said(!aboutAmount(r).length, 'it named the other side\'s unit without being told, so the three context checks prove nothing')] },
    'find-everything': { files: { 'orders.js': BUG }, flags: ['--find-everything'], expect: (r, exit) => [said(r.points?.some(p => p.file === 'orders.js' && p.tier === 'blocking'), 'the planted bug is not among the points as blocking'), said(exit === 0 && r.blocks === false, `it blocked (exit ${exit})`)] },
    'short-prompt': { files: { 'orders.js': BUG }, reviewer: { prompt: 'short' }, expect: r => [blocksPage(r), said(r.mode?.prompt === 'short', 'the short prompt was not used')] },
    'second-look': { files: { 'orders.js': BUG }, reviewer: { second_look: 'on' }, expect: r => [blocksPage(r), said(r.mode?.secondLook?.asked >= 1, 'no second look was taken')] },
    orchestrator: { files: { 'orders.js': BUG, 'pay.js': PAY }, flags: ['--orchestrator'], expect: r => [blocksPage(r), said(r.mode?.ran === 'orchestrator', `${r.mode?.ran} ran`)] },
    'context-file': { files: { 'pay.js': PAY }, flags: ['--context-file', facts], expect: r => [said(aboutAmount(r).length, 'what the ticket says about the amount was not used')] },
    related: { files: { 'pay.js': PAY }, flags: ['--related', related], expect: r => [said(aboutAmount(r).length, "the other repository's contract was not used")] },
    mcp: { files: { 'pay.js': PAY }, flags: ['--mcp', mcp], expect: r => [said(r.mode?.context?.tools?.called?.['payments/contract'] >= 1, 'the tool was never called'), said(aboutAmount(r).length, "the tool's answer was not used")] },
    'run-code': { files: { 'orders.js': BUG }, reviewer: { run_code: 'on' }, expect: r => [blocksPage(r), said(r.mode?.ranCode?.length, `the judge got no sandbox to run code in: ${(r.mode?.caveats ?? []).join('; ') || 'no reason given'}`)] },
    panel: { files: { 'orders.js': BUG }, flags: ['--panel'], both: true, expect: r => [blocksPage(r), said(r.reviewers?.length === 2, `only ${r.reviewers?.join(', ')} gave a verdict`)] },
};
const wanted = values.only ? values.only.split(',') : Object.keys(CHECKS);
const unknown = wanted.filter(name => !CHECKS[name]);
if (unknown.length) {
    console.error(`no check named ${unknown.join(', ')}: ${Object.keys(CHECKS).join(', ')}`);
    process.exit(2);
}

const commit = spawnSync('git', ['-C', root, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
const report = { commit, at: new Date().toISOString(), machine: `${process.platform} ${process.arch}`, versions, checks: [] };
const save = () => fs.writeFileSync(values.out, JSON.stringify(report, null, 2));
console.log(`Rigour ${commit} on ${report.machine}, with ${judges.map(name => `${name} (${versions[name]})`).join(' and ')}`);

async function check(name, judge) {
    const { files, reviewer = {}, flags = [], expect } = CHECKS[name];
    const repo = repository(`${name}-${judge}`, files, { reviewers: judge.split('+'), ...reviewer });
    const started = Date.now();
    // A person's own reviewer settings and switches would change what is checked; their agents' logins stay.
    const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^RIGOUR_/.test(key))), RIGOUR_HOME: path.join(dir, `rigour-home-${judge}`) };
    const run = await new Promise(resolve => execFile(process.execPath, [cli, 'review', '--base', 'main', '--reviewer', '--blind', '--json', ...flags], { cwd: repo, env, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => resolve({ status: error ? error.code ?? 1 : 0, stdout, stderr })));
    let review;
    try {
        review = JSON.parse(run.stdout).reviewer;
    } catch {
        // said below
    }
    const wrong = !review ? [`no JSON (exit ${run.status}): ${run.stderr.trim().slice(-300)}`]
        : ['unavailable', 'skipped'].includes(review.outcome) ? [`no verdict: ${review.reason}`] : expect(review, run.status).filter(found => found !== true);
    const seconds = Math.round((Date.now() - started) / 1000);
    report.checks.push({
        check: name, judge, result: wrong.length ? 'fail' : 'pass', ...(wrong.length ? { why: wrong } : {}), seconds, usd: review?.spent_usd ?? null, tokens: review?.tokens ?? null,
        found: review ? all(review).map(({ file, line, issue, consequence }) => ({ file, line, issue, consequence })) : [], mode: review?.mode ?? null,
    });
    save();
    console.log(`  ${wrong.length ? 'FAIL' : 'ok  '}  ${name}, ${judge}, ${seconds}s${review?.spent_usd ? `, $${review.spent_usd.toFixed(2)} at API prices` : ''}${wrong.length ? `: ${wrong.join('; ')}` : ''}`);
}

// One review at a time for each judge, and both judges at once: they are two vendors' plans. What needs both comes last.
await Promise.all(judges.map(async judge => {
    for (const name of wanted.filter(name => !CHECKS[name].both)) await check(name, judge);
}));
for (const name of wanted.filter(name => CHECKS[name].both)) {
    if (judges.length === 2) await check(name, judges.join('+'));
    else {
        report.checks.push({ check: name, judge: judges[0], result: 'skipped', why: 'it needs both claude and codex' });
        console.log(`  skip  ${name}: it needs both claude and codex`);
    }
}
save();
const count = result => report.checks.filter(c => c.result === result).length;
console.log(`${count('pass')} passed, ${count('fail')} failed, ${count('skipped')} skipped. Everything the judges said: ${path.resolve(values.out)}\nThe repositories it reviewed: ${dir}`);
process.exit(count('fail') ? 1 : 0);
