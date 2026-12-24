/**
 * A small MCP client, for the servers a host gives the judges (host-tools.ts): initialize, list the tools, call one. Over
 * a command's stdin and stdout, or streamable HTTP. No sampling, resources or prompts: a server that asks the client for
 * anything is told it is not supported.
 */
import { execa } from 'execa';

export interface McpTool { name: string; description?: string; inputSchema: Record<string, unknown>; annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean } }
export interface McpServer { command?: string; args?: string[]; env?: Record<string, string>; url?: string; headers?: Record<string, string> }
export interface McpClient {
    list(): Promise<McpTool[]>;
    /** The tool's text, and whether it says it failed. Pictures and other parts are named, not passed on. */
    call(tool: string, args: Record<string, unknown>): Promise<{ text: string; failed: boolean }>;
    /** Ends it; resolves once its command has ended, or after a few seconds. */
    close(): Promise<void>;
}

export const MCP_VERSION = '2025-06-18';
const CONNECT_TIMEOUT_MS = 30_000;
const CALL_TIMEOUT_MS = 60_000;
/** Pages of a server's tool list read at most. */
const MAX_PAGES = 20;
/** What a server's command gets of this process's environment: how to run, never this process's own keys. */
export const COMMAND_ENV = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TERM', 'LANG', 'TMPDIR', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE',
    'APPDATA', 'LOCALAPPDATA', 'PATHEXT', 'PROGRAMFILES', 'SYSTEMROOT', 'TEMP', 'TMP', 'USERPROFILE'];

type Ask = (method: string, params: Record<string, unknown>, timeoutMs: number) => Promise<any>;
interface Link { ask: Ask; tell(method: string): Promise<void>; close(): Promise<void> }

/** Connected and greeted, or an error that says why not. `cwd`: where its command runs. */
export async function connectMcp(server: McpServer, cwd: string): Promise<McpClient> {
    const link = server.url ? httpLink(server.url, server.headers ?? {}) : commandLink(server, cwd);
    try {
        await link.ask('initialize', { protocolVersion: MCP_VERSION, capabilities: {}, clientInfo: { name: 'rigour', version: '1' } }, CONNECT_TIMEOUT_MS);
        await link.tell('notifications/initialized');
    } catch (error) {
        await link.close();
        throw error;
    }
    return {
        async list() {
            const tools: McpTool[] = [];
            let cursor: string | undefined;
            for (let page = 0; page < MAX_PAGES; page++) {
                const answer = await link.ask('tools/list', cursor ? { cursor } : {}, CONNECT_TIMEOUT_MS);
                tools.push(...(Array.isArray(answer?.tools) ? answer.tools : []));
                cursor = answer?.nextCursor;
                if (!cursor) break;
            }
            return tools;
        },
        async call(tool, args) {
            const answer = await link.ask('tools/call', { name: tool, arguments: args }, CALL_TIMEOUT_MS);
            const parts: any[] = Array.isArray(answer?.content) ? answer.content : [];
            const text = parts.map(part => (part?.type === 'text' ? String(part.text ?? '') : part?.type === 'resource' && typeof part.resource?.text === 'string' ? part.resource.text : `[${part?.type ?? 'unknown'} left out]`)).join('\n');
            return { text: text || (answer?.structuredContent ? JSON.stringify(answer.structuredContent) : ''), failed: !!answer?.isError };
        },
        close: () => link.close(),
    };
}

/** What a JSON-RPC answer carries, or its error thrown. */
function resultOf(message: any): any {
    if (message.error) throw new Error(String(message.error.message ?? 'the server answered with an error').slice(0, 300));
    return message.result;
}

const within = <T>(work: Promise<T>, ms: number, what: string): Promise<T> => {
    let timer: NodeJS.Timeout;
    return Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} gave no answer in ${ms / 1000} s`)), ms); })]).finally(() => clearTimeout(timer));
};

/** One JSON message a line, over a command's stdin and stdout. */
function commandLink(server: McpServer, cwd: string): Link {
    const inherited = Object.fromEntries(COMMAND_ENV.flatMap(name => (process.env[name] === undefined ? [] : [[name, process.env[name]!]])));
    const child = execa(server.command!, server.args ?? [], { cwd, env: { ...inherited, ...server.env }, extendEnv: false, buffer: false, reject: false, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
    // Its last words, for the reason a review gives when it cannot be used; never a value it was given.
    let words = '';
    child.stderr!.setEncoding('utf8').on('data', (chunk: string) => { words = (words + chunk).slice(-4_000); });
    const lastWords = () => Object.values(server.env ?? {}).filter(Boolean).reduce((text, value) => text.split(value).join('[left out]'), words).trim().split('\n').filter((line, i, lines) => /error|cannot|not recognized|not found|denied|refused/i.test(line) || i === lines.length - 1)[0].trim().slice(0, 200);
    const waiting = new Map<number, { resolve: (message: any) => void; reject: (error: Error) => void }>();
    let next = 1;
    let ended: Error | undefined;
    const end = (error: Error) => {
        ended ??= error;
        for (const { reject } of waiting.values()) reject(ended);
        waiting.clear();
    };
    void child.then(result => end(new Error(`the command ended (${(result as { code?: string }).code ?? `exit ${result.exitCode ?? 'unknown'}`})${lastWords() ? `: ${lastWords()}` : ''}`)));
    child.stdin!.on('error', () => undefined); // it ended: said by its exit, above
    const send = (message: object) => { child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`); };
    let partial = '';
    child.stdout!.setEncoding('utf8').on('data', (chunk: string) => {
        const lines = (partial + chunk).split('\n');
        partial = lines.pop()!;
        for (const line of lines) {
            let message: any;
            try {
                message = JSON.parse(line);
            } catch {
                continue; // a line the server printed for people
            }
            if (message.method && message.id !== undefined) send({ id: message.id, error: { code: -32601, message: 'not supported' } });
            else if (waiting.has(message.id)) {
                waiting.get(message.id)!.resolve(message);
                waiting.delete(message.id);
            }
        }
    });
    return {
        ask: async (method, params, timeoutMs) => {
            if (ended) throw ended;
            const id = next++;
            const answer = new Promise<any>((resolve, reject) => waiting.set(id, { resolve, reject }));
            send({ id, method, params });
            return resultOf(await within(answer, timeoutMs, method).finally(() => waiting.delete(id)));
        },
        tell: async method => send({ method }),
        close: async () => {
            child.stdin!.end();
            child.kill('SIGTERM', { forceKillAfterTimeout: 2_000 });
            await within(child, 5_000, 'the command').catch(() => undefined);
        },
    };
}

/** One POST a message; the answer is JSON, or an event stream that holds it. */
function httpLink(url: string, headers: Record<string, string>): Link {
    let session: string | undefined;
    // What the server answered to initialize: every later request names it, with a session or without one.
    let version: string | undefined;
    let next = 1;
    const post = (message: object, signal: AbortSignal) => fetch(url, {
        method: 'POST', signal, body: JSON.stringify({ jsonrpc: '2.0', ...message }),
        // A redirect is an error: the headers may carry a key, meant for this address only.
        redirect: 'error',
        headers: { ...headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(session ? { 'mcp-session-id': session } : {}), ...(version ? { 'mcp-protocol-version': version } : {}) },
    });
    return {
        ask: async (method, params, timeoutMs) => {
            const id = next++;
            const response = await post({ id, method, params }, AbortSignal.timeout(timeoutMs));
            session = response.headers.get('mcp-session-id') ?? session;
            if (!response.ok) throw new Error(`HTTP ${response.status}${response.status === 401 || response.status === 403 ? ': its key was refused' : ''}`);
            const text = await answerIn(response, id);
            if (!text) throw new Error(`${method} got no answer`);
            const result = resultOf(text);
            if (method === 'initialize') version = String(result?.protocolVersion ?? MCP_VERSION);
            return result;
        },
        tell: async method => {
            const response = await post({ method }, AbortSignal.timeout(CONNECT_TIMEOUT_MS));
            await response.body?.cancel();
        },
        close: async () => {
            if (session) void fetch(url, { method: 'DELETE', redirect: 'error', headers: { ...headers, 'mcp-session-id': session, ...(version ? { 'mcp-protocol-version': version } : {}) }, signal: AbortSignal.timeout(2_000) }).catch(() => undefined);
        },
    };
}

/** The message that answers `id`, read from a JSON body or as soon as an event stream carries it. */
async function answerIn(response: Response, id: number): Promise<any> {
    const answers = (text: string) => {
        try {
            const message = JSON.parse(text);
            return message?.id === id && !message.method ? message : undefined;
        } catch {
            return undefined;
        }
    };
    if (!/text\/event-stream/.test(response.headers.get('content-type') ?? '')) return answers(await response.text());
    const decoder = new TextDecoder();
    let buffered = '';
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        buffered += decoder.decode(chunk, { stream: true });
        const events = buffered.split(/\r?\n\r?\n/);
        buffered = events.pop()!;
        for (const event of events) {
            const found = answers(event.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n'));
            if (found) return found; // leaving the loop closes the stream
        }
    }
    return undefined;
}
