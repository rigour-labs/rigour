/**
 * The tools a host lets the judges call (`rigour review --reviewer --mcp <file>`): an allowlist of read-only tools on MCP
 * servers of the host's choosing.
 *
 * No judge talks to those servers. Rigour does, and gives the judges one server of its own on this machine that holds the
 * allowed tools and nothing else. So the limit is the same for every judge and does not rest on a CLI's settings; the
 * servers' keys stay with Rigour, out of the judges' environment, where code under review could ask one to print them;
 * and every call is counted.
 *
 * As with the rest of the host's context (host-context.ts), only the command names the file, never rigour.yml.
 */
import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { COMMAND_ENV, connectMcp, MCP_VERSION, type McpClient, type McpServer, type McpTool } from './mcp-client.js';

/** The server's name in a judge, and the variable that holds its one-review key. */
export const HOST_SERVER = 'host';
export const HOST_TOOLS_KEY = 'RIGOUR_JUDGE_TOOLS_TOKEN';

/** Judges that can be given the tools. Cursor takes no server for one run, only what is in the person's own settings. */
export const TAKES_HOST_TOOLS: ReadonlySet<string> = new Set(['claude', 'codex', 'api']);

/** The allowed tools, as the record and the prompt name them. */
export const allowedTools = (config: HostToolsConfig): string[] => Object.entries(config.servers).flatMap(([server, { allow }]) => allow.map(tool => `${server}/${tool}`));

/** What a CLI judge runs with to reach them: this review's key, and no proxy in the way of an address on this machine. */
export function hostToolsEnv(tools: HostTools): Record<string, string> {
    const direct = [process.env.NO_PROXY ?? process.env.no_proxy, '127.0.0.1'].filter(Boolean).join(',');
    return { [HOST_TOOLS_KEY]: tools.key, NO_PROXY: direct, no_proxy: direct };
}

/** Calls one review may make, all its judges together: a judge in a loop must not hammer someone's server. */
const MAX_CALLS = 200;
const MAX_RESULT_CHARS = 60_000;
/** The longest tool name both CLIs take, once Claude Code has put `mcp__host__` before it. */
const MAX_NAME = 50;

export interface HostToolsConfig { servers: Record<string, McpServer & { allow: string[] }>; /** The environment variables the file reads: kept from the judges. */ variables: string[]; /** Of the servers as filled in: another value of a variable can name another server. */ hash: string }
export interface HostTool { name: string; server: string; tool: string; description: string; inputSchema: Record<string, unknown> }
export interface HostTools {
    url: string;
    key: string;
    tools: HostTool[];
    /** Allowed tools whose server does not say whether they only read. */
    unmarked: string[];
    call(name: string, args: Record<string, unknown>): Promise<{ text: string; failed: boolean }>;
    /** Calls made so far, by tool. */
    calls: Record<string, number>;
    close(): Promise<void>;
}

/** The host's file, checked: `{ "mcpServers": { "<name>": { "url" | "command", …, "allow": ["<tool>"] } } }`, `${NAME}` read from the environment. */
export function readHostTools(file: string, env: NodeJS.ProcessEnv = process.env): HostToolsConfig | { problem: string } {
    const said = (why: string) => ({ problem: `the MCP file ${path.basename(file)} ${why}` });
    let text: string;
    let parsed: any;
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch (error: any) {
        return said(`cannot be read (${error?.code ?? 'unknown error'})`);
    }
    try {
        parsed = JSON.parse(text);
    } catch {
        return said('is not JSON');
    }
    const named = parsed?.mcpServers;
    if (!named || typeof named !== 'object' || !Object.keys(named).length) return said('names no server under "mcpServers"');
    const variables = new Set<string>();
    const missing = new Set<string>();
    const filled = (value: string) => value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name: string) => {
        variables.add(name);
        if (!env[name]) missing.add(name);
        return env[name] ?? '';
    });
    const strings = (value: unknown): value is Record<string, string> => value === undefined || (!!value && typeof value === 'object' && Object.values(value).every(v => typeof v === 'string'));
    const servers: HostToolsConfig['servers'] = {};
    for (const [name, server] of Object.entries<any>(named)) {
        const wrong = !/^[A-Za-z0-9_-]{1,20}$/.test(name) ? 'needs a name of at most 20 letters, digits, - or _'
            : !server || (typeof server.url === 'string') === (typeof server.command === 'string') ? 'needs either a "url" or a "command"'
                : !Array.isArray(server.allow) || !server.allow.length || !server.allow.every((tool: unknown) => typeof tool === 'string') ? 'needs "allow": the tools the judges may call, by name'
                    : server.allow.some((tool: string) => tool.includes('*')) ? 'has a * in "allow": name each tool'
                        : !strings(server.headers) || !strings(server.env) || (server.args !== undefined && !(Array.isArray(server.args) && server.args.every((a: unknown) => typeof a === 'string'))) ? 'has headers, env or args that are not text'
                            : server.url && !safeUrl(filled(server.url)) ? 'needs an https address (or http on this machine)' : undefined;
        if (wrong) return said(`: server "${name}" ${wrong}`.replace(/^: /, 'is wrong: '));
        const each = (record?: Record<string, string>) => Object.fromEntries(Object.entries(record ?? {}).map(([key, value]) => [key, filled(value)]));
        servers[name] = { allow: [...new Set<string>(server.allow)], ...(server.url ? { url: filled(server.url), headers: each(server.headers) } : { command: filled(server.command), args: (server.args ?? []).map(filled), env: each(server.env) }) };
    }
    if (missing.size) return said(`reads ${[...missing].map(name => `\${${name}}`).join(', ')}, not set here`);
    return { servers, variables: [...variables].filter(name => !COMMAND_ENV.includes(name)), hash: hashOf(JSON.stringify(servers)).slice(0, 16) };
}

function safeUrl(text: string): boolean {
    try {
        const url = new URL(text);
        return url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname));
    } catch {
        return false;
    }
}

/** Connects to the servers and serves their allowed tools to this review's judges, or says why not: a tool that is missing, or that changes things. */
export async function serveHostTools(config: HostToolsConfig): Promise<HostTools | { problem: string }> {
    const clients = new Map<string, McpClient>();
    // The commands start in an empty folder of their own: none may pick up a program or a setting from the change under review.
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'rigour-mcp-'));
    const closeAll = async () => {
        await Promise.all([...clients.values()].map(client => client.close()));
        try {
            fs.rmSync(empty, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        } catch {
            // Windows keeps a folder a program still runs in: an empty one left in the temporary folder never costs the review
        }
    };
    const tools: HostTool[] = [];
    const unmarked: string[] = [];
    // Every server at once: each can take seconds to start.
    const problems = await Promise.all(Object.entries(config.servers).map(async ([server, { allow, ...how }]) => {
        let listed: McpTool[];
        try {
            const client = await connectMcp(how, empty);
            clients.set(server, client);
            listed = await client.list();
        } catch (error) {
            return `the MCP server ${server} could not be used: ${error instanceof Error ? error.message : String(error)}`;
        }
        for (const name of allow) {
            const tool = listed.find(t => t.name === name);
            if (!tool) return `the MCP server ${server} has no tool ${name}`;
            if (tool.annotations?.readOnlyHint === false || tool.annotations?.destructiveHint === true) return `the MCP server ${server} says its tool ${name} changes things: judges get only tools that read`;
            if (tool.annotations?.readOnlyHint !== true) unmarked.push(`${server}/${name}`);
            tools.push({ name: toolName(server, name), server, tool: name, description: `[${server}] ${tool.description ?? name}`, inputSchema: tool.inputSchema ?? { type: 'object' } });
        }
        return undefined;
    }));
    const problem = problems.find(Boolean);
    if (problem) {
        await closeAll();
        return { problem };
    }
    tools.sort((a, b) => a.name.localeCompare(b.name) || a.server.localeCompare(b.server)); // the servers answer in any order
    // `a` with `b__c` and `a__b` with `c` read the same: every tool of a shared name gets its hash.
    const shared = new Set(tools.map(t => t.name).filter((name, i, names) => names.indexOf(name) !== i));
    for (const tool of tools) if (shared.has(tool.name)) tool.name = hashedName(tool.server, tool.tool);
    const calls: Record<string, number> = {};
    let made = 0;
    const call: HostTools['call'] = async (name, args) => {
        const tool = tools.find(t => t.name === name);
        if (!tool) return { text: `refused: no tool named ${name}`, failed: true };
        if (made >= MAX_CALLS) return { text: `refused: this review has made its ${MAX_CALLS} calls`, failed: true };
        made++;
        const label = `${tool.server}/${tool.tool}`;
        calls[label] = (calls[label] ?? 0) + 1;
        try {
            const { text, failed } = await clients.get(tool.server)!.call(tool.tool, args);
            return { text: text.length > MAX_RESULT_CHARS ? `${text.slice(0, MAX_RESULT_CHARS)}\n…[cut at ${MAX_RESULT_CHARS} characters]` : text, failed };
        } catch (error) {
            return { text: `the call failed: ${error instanceof Error ? error.message : String(error)}`, failed: true };
        }
    };
    const key = randomBytes(24).toString('hex');
    const server = judgeServer(key, tools, call);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    server.unref();
    const { port } = server.address() as { port: number };
    return {
        url: `http://127.0.0.1:${port}/mcp`, key, tools, unmarked: unmarked.sort(), call, calls,
        close: async () => {
            server.close();
            server.closeAllConnections();
            await closeAll();
        },
    };
}

/** `<server>__<tool>` as both CLIs take it: letters, digits, - and _, a long one cut and told apart by a hash. */
function toolName(server: string, tool: string): string {
    const name = `${server}__${tool}`;
    return /^[A-Za-z0-9_-]+$/.test(name) && name.length <= MAX_NAME ? name : hashedName(server, tool);
}

const hashedName = (server: string, tool: string) => `${`${server}__${tool.replace(/[^A-Za-z0-9_-]/g, '_')}`.slice(0, MAX_NAME - 7)}_${hashOf(`${server}/${tool}`).slice(0, 6)}`;
const hashOf = (text: string) => createHash('sha256').update(text).digest('hex');

/** The one server a judge is given: MCP over HTTP on this machine, for whoever holds this review's key. */
function judgeServer(key: string, tools: HostTool[], call: HostTools['call']): http.Server {
    const expected = Buffer.from(`Bearer ${key}`);
    const allowed = (req: http.IncomingMessage) => {
        const given = Buffer.from(String(req.headers.authorization ?? ''));
        return given.length === expected.length && timingSafeEqual(given, expected);
    };
    return http.createServer((req, res) => {
        const answer = (status: number, body?: object) => {
            res.writeHead(status, body ? { 'content-type': 'application/json' } : {});
            res.end(body ? JSON.stringify(body) : undefined);
        };
        let text = '';
        req.setEncoding('utf8').on('data', chunk => { text += chunk; });
        req.on('end', async () => {
            if (!allowed(req)) return answer(401);
            if (req.method !== 'POST') return answer(405); // no stream of its own, and no session to end
            let message: any;
            try {
                message = JSON.parse(text);
            } catch {
                return answer(400);
            }
            if (message?.id === undefined) return answer(202); // a notification
            const reply = (result: object) => answer(200, { jsonrpc: '2.0', id: message.id, result });
            if (message.method === 'initialize') return reply({ protocolVersion: message.params?.protocolVersion ?? MCP_VERSION, capabilities: { tools: {} }, serverInfo: { name: 'rigour-host-tools', version: '1' } });
            if (message.method === 'ping') return reply({});
            if (message.method === 'tools/list') return reply({ tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema, annotations: { readOnlyHint: true } })) });
            if (message.method === 'tools/call') {
                const { text: said, failed } = await call(String(message.params?.name ?? ''), message.params?.arguments ?? {});
                return reply({ content: [{ type: 'text', text: said }], ...(failed ? { isError: true } : {}) });
            }
            return answer(200, { jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'not supported' } });
        });
    });
}
