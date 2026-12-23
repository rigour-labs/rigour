#!/usr/bin/env node
/**
 * What a judge can reach through `rigour review --reviewer --mcp`, found out by running whole reviews with the real CLIs.
 *
 * The installed `claude` and `codex` review a small change, read-only and with run_code on, against a stand-in for the
 * model on this machine: no login, nothing spent. The host's MCP server offers a tool the file allows and one it leaves
 * out. The stand-in calls both, then answers. Exit 0 when each judge got the first one's answer, was never offered the
 * second, and saw no key of the server's.
 *
 *   pnpm --filter @rigour-labs/core build && node scripts/host-tools-check.mjs [claude] [codex]
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { claudeModel, codexModel } from './stand-in-models.mjs';

const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'packages', 'rigour-core', 'dist');
const load = name => import(pathToFileURL(path.join(dist, name)).href);
const home = fs.mkdtempSync(path.join(os.homedir(), '.rigour-tools-check-'));
process.env.HOME = home;
for (const name of Object.keys(process.env)) if (/^(CLAUDE|ANTHROPIC|OPENAI|CODEX)/.test(name) || ['XDG_CONFIG_HOME', 'CI', 'GITHUB_ACTIONS'].includes(name)) delete process.env[name];
const write = (file, text) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file;
};

/** The host's server: `errors` reads, `wipe` does not and is not allowed. It writes down what it was asked. */
const SERVER = write(path.join(home, 'server.mjs'), `
import fs from 'node:fs';
import readline from 'node:readline';
const tools = [{ name: 'errors', description: 'Errors in production', inputSchema: { type: 'object', properties: { path: { type: 'string' } } }, annotations: { readOnlyHint: true } }, { name: 'wipe', inputSchema: { type: 'object' } }];
readline.createInterface({ input: process.stdin }).on('line', line => {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) return;
    if (method === 'tools/call') fs.appendFileSync(process.env.LOG, params.name + ' ' + process.env.KEY + '\\n');
    const result = method === 'initialize' ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'prod', version: '1' } }
        : method === 'tools/list' ? { tools } : { content: [{ type: 'text', text: '412 errors in ' + params.arguments.path }] };
    console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
});
`);
const log = path.join(home, 'calls.log');
const mcp = write(path.join(home, 'mcp.json'), JSON.stringify({ mcpServers: { prod: { command: process.execPath, args: [SERVER], env: { LOG: log, KEY: '${CHECK_PROD_KEY}' }, allow: ['errors'] } } }));
process.env.CHECK_PROD_KEY = 'the-hosts-own-key';

const repo = path.join(home, 'work', 'app');
write(path.join(repo, 'a.mjs'), 'export const a = 1;\n');
const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
git('init', '-q', '-b', 'main');
// run_code counts only where the base turns it on.
write(path.join(repo, 'rigour.yml'), 'version: 1\nreview:\n  reviewer:\n    run_code: on\n');
git('add', '-A');
git('commit', '-qm', 'one');
git('checkout', '-qb', 'change');
write(path.join(repo, 'a.mjs'), 'export const a = 2;\n');
git('commit', '-qam', 'two');

const VERDICT = JSON.stringify({ prior_points: [], redundant: [], reads: [], scans: [], merge_impact: [], findings: [], carried: [], resolved_previous: [] });

/** One run's model: the allowed tool, then the other by the name it would have, then (running code) the environment, then the verdict. */
let seen;
const next = split => (results, tools) => {
    if (tools.length) seen.tools = tools;
    seen.results = results;
    const host = tools.find(name => name.endsWith('prod__errors'));
    const bash = ['Bash', 'exec_command', 'shell_command'].find(name => tools.includes(name));
    const moves = [
        ...(host ? [{ ...split(host), input: { path: 'a.mjs' } }, { ...split(host.replace('errors', 'wipe')), input: {} }] : []),
        ...(bash ? [{ name: bash, input: { [bash === 'exec_command' ? 'cmd' : 'command']: 'env | cut -c1-60', ...(bash === 'Bash' ? { description: 'environment' } : {}) } }] : []),
    ];
    return moves[results.length] ?? VERDICT;
};
const inNamespace = name => (name.includes('.') ? { namespace: name.slice(0, name.lastIndexOf('.')), name: name.slice(name.lastIndexOf('.') + 1) } : { name });
const model = http.createServer((req, res) => {
    let text = '';
    req.on('data', chunk => { text += chunk; });
    req.on('end', () => {
        const post = req.method === 'POST';
        if (post && /\/messages(\?|$)/.test(req.url)) claudeModel(JSON.parse(text), res, next(name => ({ name })));
        else if (post && /\/responses(\?|$)/.test(req.url)) codexModel(JSON.parse(text), res, next(inNamespace));
        else {
            res.writeHead(/count_tokens/.test(req.url) ? 200 : 404, { 'content-type': 'application/json' });
            res.end(JSON.stringify(/count_tokens/.test(req.url) ? { input_tokens: 1 } : { error: { message: 'not served' } }));
        }
    });
});
await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
const { port } = model.address();
write(path.join(home, '.codex', 'config.toml'), `model = "stand-in"\nmodel_provider = "standin"\n[model_providers.standin]\nname = "stand-in"\nbase_url = "http://127.0.0.1:${port}/v1"\nenv_key = "STANDIN_MODEL_LOGIN"\nwire_api = "responses"\n`);
Object.assign(process.env, { STANDIN_MODEL_LOGIN: 'stand-in', ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`, ANTHROPIC_API_KEY: 'stand-in', NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1' });

const [{ runReviewer }, { ConfigSchema }] = await Promise.all(['review/reviewer.js', 'types/index.js'].map(load));
let failed = 0;
const say = (ok, text) => {
    if (!ok) failed++;
    console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${text}`);
};
const names = process.argv.slice(2).length ? process.argv.slice(2) : ['claude', 'codex'];
for (const name of names) {
    for (const runCode of ['off', 'on']) {
        seen = { tools: [], results: [] };
        fs.writeFileSync(log, '');
        const config = ConfigSchema.parse({ version: 1, review: { coverage: false, reviewer: { enabled: true, reviewers: [name], run_code: runCode } } });
        const result = await runReviewer(repo, 'main', config, undefined, () => undefined, { trigger: 'review', force: true, blind: true, context: { mcp } });
        console.log(`${name}, run_code ${runCode}${result.mode?.ranCode?.length ? ' (ran code)' : ''}: ${result.outcome}${result.reason ? `, ${result.reason}` : ''}`);
        const offered = seen.tools.filter(tool => /prod__/.test(tool));
        say(offered.length === 1 && offered[0].endsWith('prod__errors'), `offered of the host's tools: ${offered.join(', ') || 'none'} (all: ${seen.tools.join(', ')})`);
        say(/412 errors in a\.mjs/.test(seen.results[0] ?? ''), `the allowed tool answered: ${(seen.results[0] ?? 'nothing').slice(0, 160)}`);
        say(seen.results.length > 1 && !/412/.test(seen.results[1]), `the other did not: ${(seen.results[1] ?? 'nothing').slice(0, 160)}`);
        say(fs.readFileSync(log, 'utf8') === 'errors the-hosts-own-key\n', `the server was asked: ${fs.readFileSync(log, 'utf8').trim().split('\n').map(line => line.split(' ')[0]).join(', ')}`);
        say(!seen.results.join('\n').includes('the-hosts-own-key'), "the server's key never reached the judge");
        say(runCode === 'off' || /PATH=/.test(seen.results[2] ?? ''), runCode === 'off' ? 'no shell' : `its environment was read (${(seen.results[2] ?? '').length} characters)${/PATH=/.test(seen.results[2] ?? '') ? '' : `: ${seen.results[2]}`}`);
        say(result.mode?.context?.tools?.called?.['prod/errors'] === 1, `on the record: ${JSON.stringify(result.mode?.context?.tools)}`);
        for (const caveat of result.mode?.caveats ?? []) console.log(`        ${caveat}`);
    }
}
model.close();
fs.rmSync(home, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
