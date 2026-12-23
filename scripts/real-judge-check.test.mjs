/**
 * The check of the checker: stand-in `claude` and `codex` that review as the real ones answer, so what passes, what
 * fails and what the result file keeps is known without a model.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';

const CHECK = path.join(path.dirname(fileURLToPath(import.meta.url)), 'real-judge-check.mjs');
// The stand-ins are scripts with a shebang line, which Windows does not run.
const options = { skip: process.platform === 'win32' };

/** It finds the dropped order in the diff, and the wrong amount only where the host told it, or its tool did. */
const REVIEW = `
const review = async (prompt, tools) => {
    const diff = fs.readFileSync(/(\\S+full\\.diff)/.exec(prompt)[1], 'utf8');
    let told = /facts\\.md|payments/.test(prompt);
    if (tools) {
        const headers = { authorization: 'Bearer ' + process.env.RIGOUR_JUDGE_TOOLS_TOKEN, 'content-type': 'application/json' };
        const call = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'payments__contract', arguments: { path: '/v1/charges' } } };
        told = /thousandths/.test(await (await fetch(tools.url, { method: 'POST', headers, body: JSON.stringify(call) })).text());
    }
    const finding = (file, line, issue, consequence, quote) => ({ class: 'correctness', severity: 'blocking', file, line, issue, consequence, input: 'any order', quote });
    const findings = [];
    if (/start \\+ 1/.test(diff)) findings.push(finding('orders.js', 4, 'drops the first order', 'an order is never shown', '    return orders.slice(start + 1, start + size);'));
    if (told && /total \\* 100\\)/.test(diff)) findings.push(finding('pay.js', 5, 'the wrong amount is charged', 'the service counts in thousandths, so a tenth is charged', "    return post('/v1/charges', { amount: Math.round(order.total * 100), currency: 'EUR', reference: order.id }); // cents"));
    return prompt.includes('Try to disprove') ? { answers: [] } : { prior_points: [], findings };
};`;
const CLAUDE = body => `#!/usr/bin/env node
const fs = require('fs');
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('9999.0.0 (Claude Code)'); process.exit(0); }
${body}
const config = args.indexOf('--mcp-config');
review(args[args.indexOf('-p') + 1], config < 0 ? undefined : JSON.parse(args[config + 1]).mcpServers.host).then(answer => console.log(JSON.stringify({ type: 'result', result: JSON.stringify(answer), total_cost_usd: 0.01 })));
`;
// This one never calls a tool it was given, as a judge may choose to.
const CODEX = `#!/usr/bin/env node
const fs = require('fs');
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('codex-cli 9999.0.0'); process.exit(0); }
${REVIEW}
review(args[args.length - 1]).then(answer => console.log(JSON.stringify({ type: 'item.completed', item: { text: JSON.stringify(answer) } })));
`;

let dir;
before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'real-judge-check-test-'));
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

/** Runs the check with these stand-ins ahead of any real CLI. */
function check(name, clis, ...args) {
    const bin = path.join(dir, name);
    fs.mkdirSync(bin);
    for (const [cli, text] of Object.entries(clis)) fs.writeFileSync(path.join(bin, cli), text, { mode: 0o755 });
    const out = path.join(bin, 'result.json');
    const run = spawnSync(process.execPath, [CHECK, '--out', out, ...args], { encoding: 'utf8', env: { ...process.env, TMPDIR: bin, PATH: `${bin}${path.delimiter}${process.env.PATH}` } });
    const report = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : undefined;
    return { status: run.status, out: run.stdout, err: run.stderr, report, result: (check, judge) => report.checks.find(c => c.check === check && c.judge === judge) };
}

test('each check passes for a judge that does its job, and names what a judge left out', options, () => {
    const { status, out, report, result } = check('both', { claude: CLAUDE(REVIEW), codex: CODEX }, '--only', 'plain,clean,no-context,related,mcp,panel');
    const failed = report.checks.filter(c => c.result !== 'pass').map(c => [c.check, c.judge, c.why]);
    assert.deepEqual(failed, [['mcp', 'codex', ['the tool was never called']]], out);
    assert.equal(status, 1);
    assert.equal(report.checks.length, 11); // five for each judge, and one for both
    // The file keeps the review whole, so anyone can see why a check passed.
    assert.match(JSON.stringify(result('mcp', 'claude').review), /the service counts in thousandths/);
    assert.equal(result('plain', 'claude').review.items[0].quote, '    return orders.slice(start + 1, start + size);');
});

test('a missed bug and a guess without the context both fail', options, () => {
    const blind = CLAUDE('const review = async () => ({ prior_points: [], findings: [] });');
    const missed = check('missed', { claude: blind }, '--judge', 'claude', '--only', 'plain,panel');
    assert.equal(missed.status, 1);
    assert.deepEqual(missed.result('plain', 'claude').why, ['the planted bug was not blocked']);

    const guesses = check('guesses', { claude: CLAUDE(REVIEW.replace('/facts\\.md|payments/.test(prompt)', 'true')) }, '--judge', 'claude', '--only', 'no-context');
    assert.match(guesses.result('no-context', 'claude').why[0], /without being told/);
});

test('a judge that gives no verdict fails, with what it said', options, () => {
    const broken = check('broken', { claude: CLAUDE("const review = async () => { console.error('usage limit reached'); process.exit(1); };") }, '--judge', 'claude', '--only', 'plain,panel');
    assert.equal(broken.status, 1);
    assert.match(broken.result('plain', 'claude').why[0], /^no verdict: /);
    assert.ok(broken.result('plain', 'claude').review.reason);
    assert.equal(broken.report.checks.find(c => c.check === 'panel').result, 'skipped'); // one judge is no panel
});

test('an unknown check is refused before anything runs', options, () => {
    const { status, err, report } = check('unknown', { claude: CLAUDE(REVIEW) }, '--only', 'plain,nothing');
    assert.equal(status, 2);
    assert.match(err, /no check named nothing/);
    assert.equal(report, undefined);
});
