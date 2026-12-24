import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readHostContext } from './host-context.js';
import { HOST_TOOLS_KEY, hostToolsEnv, readHostTools, serveHostTools, type HostTools } from './host-tools.js';

let dir: string;
let open: Array<{ close(): void | Promise<void> }>;
beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'host-tools-')));
    open = [];
});
afterEach(async () => {
    vi.unstubAllEnvs();
    for (const each of open) await each.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const TOOLS = [
    { name: 'errors', description: 'Errors in production', inputSchema: { type: 'object', properties: { path: { type: 'string' } } }, annotations: { readOnlyHint: true } },
    { name: 'read.file', inputSchema: { type: 'object' } },
    { name: 'wipe', inputSchema: { type: 'object' }, annotations: { destructiveHint: true } },
];
/** What the host's own server answers, over either transport; its answer names what it was started with. */
const answerTo = (message: any, secret: string) => (message.method === 'initialize' ? { protocolVersion: message.params.protocolVersion, capabilities: {}, serverInfo: { name: 's', version: '1' } }
    : message.method === 'tools/list' ? { tools: message.params.cursor ? TOOLS.slice(1) : TOOLS.slice(0, 1), ...(message.params.cursor ? {} : { nextCursor: '2' }) }
        : { content: [{ type: 'text', text: `${message.params.name} ${JSON.stringify(message.params.arguments)} ${secret}` }, { type: 'image', data: '' }] });
const command = () => {
    const file = path.join(dir, 'server.mjs');
    fs.writeFileSync(file, `import readline from 'node:readline';
const TOOLS = ${JSON.stringify(TOOLS)};
const answerTo = ${answerTo.toString()};
console.log('listening'); // not JSON: a server's own chatter
readline.createInterface({ input: process.stdin }).on('line', line => {
    const message = JSON.parse(line);
    if (message.id !== undefined) console.log(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: answerTo(message, String(process.env.KEY) + ' ' + String(process.env.OTHER_TOKEN)) }));
});
`);
    return { command: process.execPath, args: [file] };
};
const file = (config: unknown) => {
    const at = path.join(dir, 'mcp.json');
    fs.writeFileSync(at, typeof config === 'string' ? config : JSON.stringify(config));
    return at;
};
const read = (servers: Record<string, unknown>, env: NodeJS.ProcessEnv = {}) => readHostTools(file({ mcpServers: servers }), env);
const serve = async (servers: Record<string, unknown>, env?: NodeJS.ProcessEnv) => {
    const config = read(servers, env);
    if ('problem' in config) throw new Error(config.problem);
    const served = await serveHostTools(config);
    if (!('problem' in served)) open.push(served);
    return served;
};
const served = async (...args: Parameters<typeof serve>) => {
    const tools = await serve(...args);
    if ('problem' in tools) throw new Error(tools.problem);
    return tools;
};
/** As a judge's CLI asks. */
const ask = async (tools: HostTools, method: string, params: object = {}, key = tools.key) => {
    const response = await fetch(tools.url, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    return response.ok ? (await response.json() as any).result : response.status;
};

describe("the host's MCP file", () => {
    it('takes a key from the environment, names the variable to keep from the judges, and never one a program needs to run', () => {
        const config = read({ prod: { url: 'https://mcp.example.com', headers: { Authorization: 'Bearer ${PROD_KEY}' }, allow: ['errors'] }, local: { command: '${HOME}/bin/server', allow: ['a'] } }, { PROD_KEY: 'k', HOME: '/home/me' });
        expect(config).toMatchObject({ servers: { prod: { headers: { Authorization: 'Bearer k' } }, local: { command: '/home/me/bin/server' } }, variables: ['PROD_KEY'] });
    });

    it('is another one when a variable in it names another server', () => {
        const hash = (url: string) => (read({ prod: { url: '${MCP_URL}', allow: ['errors'] } }, { MCP_URL: url }) as { hash: string }).hash;
        expect(hash('https://staging.example.com')).toBe(hash('https://staging.example.com'));
        expect(hash('https://staging.example.com')).not.toBe(hash('https://prod.example.com'));
    });

    it('is refused, with what to change, when it is not one', () => {
        const problem = (config: unknown) => (readHostTools(file(config), {}) as { problem?: string }).problem;
        const server = (s: object) => problem({ mcpServers: { prod: s } });
        expect((readHostTools(path.join(dir, 'nope.json')) as { problem: string }).problem).toBe('the MCP file nope.json cannot be read (ENOENT)');
        expect(problem('{')).toContain('is not JSON');
        expect(problem({ servers: {} })).toContain('names no server under "mcpServers"');
        expect(problem({ mcpServers: { 'a b': { command: 'x', allow: ['a'] } } })).toContain('needs a name');
        expect(server({ allow: ['a'] })).toBe('the MCP file mcp.json is wrong: server "prod" needs either a "url" or a "command"');
        expect(server({ command: 'x' })).toContain('needs "allow"');
        expect(server({ command: 'x', allow: ['*'] })).toContain('name each tool');
        expect(server({ command: 'x', allow: ['a'], env: { A: 1 } })).toContain('not text');
        expect(server({ url: 'http://mcp.example.com', allow: ['a'] })).toContain('needs an https address');
        expect(server({ command: 'x', env: { A: '${NOT_HERE}' }, allow: ['a'] })).toBe('the MCP file mcp.json reads ${NOT_HERE}, not set here');
    });

    it('is refused inside the repository under review, through a link too', () => {
        const [repo, outside] = [path.join(dir, 'repo'), path.join(dir, 'outside')];
        for (const each of [repo, outside]) fs.mkdirSync(each);
        fs.writeFileSync(path.join(repo, 'mcp.json'), JSON.stringify({ mcpServers: { prod: { command: 'x', allow: ['a'] } } }));
        fs.symlinkSync(repo, path.join(outside, 'link'), 'junction');
        for (const mcp of ['mcp.json', path.join(outside, 'link', 'mcp.json')]) expect(readHostContext(repo, { mcp })).toEqual({ problem: expect.stringContaining('inside the repository under review') });
        fs.copyFileSync(path.join(repo, 'mcp.json'), path.join(outside, 'mcp.json'));
        expect(readHostContext(repo, { mcp: '../outside/mcp.json' })).toMatchObject({ tools: { servers: { prod: { allow: ['a'] } } } });
    });
});

describe('the tools a judge is served', () => {
    it('are the allowed ones alone, for whoever holds the key, and counted', async () => {
        const tools = await served({ prod: { ...command(), allow: ['errors', 'read.file'] } });
        const { tools: listed } = await ask(tools, 'tools/list');
        expect(listed.map((t: any) => t.name)).toEqual(['prod__errors', expect.stringMatching(/^prod__read_file_[0-9a-f]{6}$/)]);
        expect(tools.unmarked).toEqual(['prod/read.file']);
        expect((await ask(tools, 'tools/call', { name: 'prod__errors', arguments: { path: 'a.ts' } })).content[0].text).toContain('errors {"path":"a.ts"}');
        expect((await ask(tools, 'tools/call', { name: listed[1].name })).content[0].text).toContain('read.file {}\u0020');
        for (const name of ['prod__wipe', 'wipe', 'errors']) expect(await ask(tools, 'tools/call', { name })).toMatchObject({ isError: true });
        expect(await ask(tools, 'tools/list', {}, 'another')).toBe(401);
        expect(tools.calls).toEqual({ 'prod/errors': 1, 'prod/read.file': 1 });
    });

    it("start their server with its own variables, never this process's keys", async () => {
        vi.stubEnv('OTHER_TOKEN', 'not-for-it');
        const tools = await served({ prod: { ...command(), env: { KEY: '${PROD_KEY}' }, allow: ['errors'] } }, { PROD_KEY: 'its-key' });
        expect((await tools.call('prod__errors', {})).text).toBe('errors {} its-key undefined\n[image left out]');
    });

    it.each(['application/json', 'text/event-stream'])('reach a server over HTTP that answers in %s, with its key', async type => {
        const seen: Array<string | undefined> = [];
        const versions: Array<unknown> = [];
        const server = http.createServer((req, res) => {
            let text = '';
            req.on('data', chunk => { text += chunk; }).on('end', () => {
                seen.push(req.headers.authorization);
                const message = text ? JSON.parse(text) : {};
                if (message.method !== 'initialize') versions.push(req.headers['mcp-protocol-version']);
                if (message.id === undefined) return res.writeHead(202).end();
                const answer = JSON.stringify({ jsonrpc: '2.0', id: message.id, result: answerTo(message, String(req.headers['mcp-session-id'])) });
                res.writeHead(200, { 'content-type': type, ...(type === 'application/json' ? {} : { 'mcp-session-id': 'one' }) });
                // A stream left open after the answer: what comes first counts.
                return type === 'application/json' ? res.end(answer) : res.write(`event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\n\ndata: ${answer}\n\n`);
            });
        });
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        open.push({ close: () => { server.close(); server.closeAllConnections(); } });
        const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
        const tools = await served({ prod: { url, headers: { Authorization: 'Bearer ${PROD_KEY}' }, allow: ['errors'] } }, { PROD_KEY: 'k' });
        expect((await tools.call('prod__errors', {})).text).toContain(`errors {} ${type === 'application/json' ? undefined : 'one'}`);
        expect(new Set(versions)).toEqual(new Set(['2025-06-18'])); // with a session or without one
        expect(new Set(seen)).toEqual(new Set(['Bearer k']));
    });

    it('reach the server they are on when two names read the same', async () => {
        const server = (tool: string, said: string) => ({ command: process.execPath, args: ['-e', `require('readline').createInterface({ input: process.stdin }).on('line', l => { const m = JSON.parse(l); if (m.id) console.log(JSON.stringify({ id: m.id, result: m.method === 'tools/list' ? { tools: [{ name: '${tool}', inputSchema: {} }] } : { content: [{ type: 'text', text: '${said}' }] } })); })`], allow: [tool] });
        const tools = await served({ a: server('b__c', 'one'), a__b: server('c', 'two') });
        expect(new Set(tools.tools.map(t => t.name)).size).toBe(2);
        for (const { name, server: on } of tools.tools) expect((await tools.call(name, {})).text).toBe(on === 'a' ? 'one' : 'two');
    });

    it('are not served at all when one is missing, changes things, or its server cannot be used', async () => {
        expect(await serve({ prod: { ...command(), allow: ['nope'] } })).toEqual({ problem: 'the MCP server prod has no tool nope' });
        expect(await serve({ prod: { ...command(), allow: ['errors', 'wipe'] } })).toEqual({ problem: expect.stringContaining('says its tool wipe changes things') });
        expect(await serve({ prod: { command: path.join(dir, 'nope'), allow: ['a'] } })).toEqual({ problem: expect.stringMatching(/ENOENT|not recognized/) }); // the shell's own words on Windows
        const failing = { command: process.execPath, args: ['-e', 'console.error("bad key " + process.env.KEY); process.exit(3)'], env: { KEY: 'its-key' } };
        expect(await serve({ prod: { ...failing, allow: ['a'] } })).toEqual({ problem: 'the MCP server prod could not be used: the command ended (exit 3): bad key [left out]' });
    });

    it('stop answering once a review has made its calls', async () => {
        const tools = await served({ prod: { ...command(), allow: ['errors'] } });
        for (let i = 0; i < 200; i++) expect((await tools.call('prod__errors', {})).failed).toBe(false);
        expect(await tools.call('prod__errors', {})).toEqual({ text: 'refused: this review has made its 200 calls', failed: true });
    });
});

it('gives a CLI its key and a way past a proxy to this machine, keeping what already goes past it', () => {
    vi.stubEnv('NO_PROXY', 'internal.example.com');
    expect(hostToolsEnv({ key: 'k' } as HostTools)).toEqual({ [HOST_TOOLS_KEY]: 'k', NO_PROXY: 'internal.example.com,127.0.0.1', no_proxy: 'internal.example.com,127.0.0.1' });
});
