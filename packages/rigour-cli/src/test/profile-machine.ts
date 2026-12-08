/**
 * Tests only: a machine with several Rigour profiles, for the profile isolation tests. A throwaway real home, a home
 * per profile, real git repositories, and the built `rigour` and `rigour-mcp` started in their own processes the way an
 * agent starts them; nothing in Rigour's storage is replaced.
 */
import { spawn, spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import type { RigourProfile } from '@rigour-labs/core/profile';

const here = path.dirname(fileURLToPath(import.meta.url));
const cliBin = path.resolve(here, '../../dist/bin.js');
const mcpBin = path.resolve(here, '../../../rigour-mcp/dist/bin.js');
/** Core's built modules, as this package resolves `@rigour-labs/core`, for a child process to import. */
const core = path.resolve(here, '../../node_modules/@rigour-labs/core/dist');
export const coreUrl = pathToFileURL(path.join(core, 'index.js')).href;
export const profileUrl = pathToFileURL(path.join(core, 'utils', 'profile.js')).href;
/** One of core's built modules by its path under dist/, for what core keeps to itself. */
export const coreModuleUrl = (module: string) => pathToFileURL(path.join(core, module)).href;
/** A Studio page's loader in the built CLI, as the Studio server imports it. */
export const studioUrl = (module: string) => pathToFileURL(path.resolve(here, '../../dist/commands', module)).href;

/** Variables a child keeps from the test process: the throwaway agent home and fake Claude CLI vitest.setup.ts made. */
const KEPT = new Set(['RIGOUR_AGENT_HOME', 'RIGOUR_CLAUDE_CLI']);

export class Machine {
    readonly root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'profile-iso-')));
    readonly home = this.at('home');

    constructor() {
        fs.mkdirSync(this.home);
    }

    at(...parts: string[]): string {
        return path.join(this.root, ...parts);
    }

    /** A git repository with one committed file, `src/orders.ts`, and the origin given. */
    repo(rel: string, origin?: string): string {
        const dir = this.at(rel);
        fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
        const git = (...args: string[]) => spawnSync('git', ['-C', dir, ...args], { env: this.env() });
        git('init', '-q', '-b', 'main');
        if (origin) git('remote', 'add', 'origin', origin);
        fs.writeFileSync(path.join(dir, 'src', 'orders.ts'), 'export function saveOrder() {}\n');
        git('add', '-A');
        git('-c', 'user.email=dev@example.com', '-c', 'user.name=dev', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'init');
        return dir;
    }

    profiles(list: RigourProfile[]): void {
        fs.writeFileSync(this.at('profiles.json'), JSON.stringify({ profiles: list }, null, 2));
    }

    /** The environment an agent starts Rigour with: this machine's home and profiles, nothing Rigour-specific from the shell. */
    env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
        const inherited = Object.entries(process.env).filter(([name]) => !name.startsWith('RIGOUR_') || KEPT.has(name));
        return {
            ...Object.fromEntries(inherited), HOME: this.home, USERPROFILE: this.home, RIGOUR_PROFILES: this.at('profiles.json'),
            RIGOUR_TELEMETRY: '0', RIGOUR_UPDATE_CHECK: '0', ...extra,
        };
    }

    /** `rigour <args>` in `cwd`, as its own process; stdout and stderr together. */
    rigour(cwd: string, args: string[], options: { input?: string; env?: Record<string, string> } = {}): string {
        const run = this.run(cwd, args, options);
        return `${run.stdout}${run.stderr}`;
    }

    /** `rigour <args>` in `cwd`, as its own process, for its exit code too. */
    run(cwd: string, args: string[], options: { input?: string; env?: Record<string, string> } = {}): { status: number | null; stdout: string; stderr: string } {
        return spawnSync(process.execPath, [cliBin, ...args], { cwd, input: options.input ?? '', env: this.env(options.env), encoding: 'utf8', timeout: 60_000 });
    }

    /** A module script run in `cwd` after the profile is applied there, as bin.ts applies it; prints what it returns as JSON. */
    script(cwd: string, body: string, env: Record<string, string> = {}): any {
        const code = `const { applyProfile } = await import(${JSON.stringify(profileUrl)}); applyProfile(process.cwd());\n`
            + `const result = await (async () => { ${body} })(); process.stdout.write(JSON.stringify(result ?? null));`;
        const run = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd, env: this.env(env), encoding: 'utf8', timeout: 60_000 });
        if (run.status !== 0) throw new Error(`script failed in ${cwd}: ${run.stderr}`);
        return JSON.parse(run.stdout);
    }

    /** Every file under a home's state directory, relative to it. */
    stateFiles(home: string): string[] {
        const dir = path.join(home, '.rigour');
        if (!fs.existsSync(dir)) return [];
        return (fs.readdirSync(dir, { recursive: true }) as string[]).filter(f => fs.statSync(path.join(dir, f)).isFile()).sort();
    }

    remove(): void {
        fs.rmSync(this.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
}

/** One MCP server started for `cwd` (RIGOUR_CWD), as an agent registers it; each call's text, then the server stops. */
export async function mcpCalls(machine: Machine, cwd: string, calls: Array<[string, Record<string, unknown>]>, env: Record<string, string> = {}): Promise<string[]> {
    if (!fs.existsSync(mcpBin)) throw new Error(`Build rigour-mcp first: ${mcpBin} is missing.`);
    const child = spawn(process.execPath, [mcpBin], { cwd, env: machine.env({ RIGOUR_CWD: cwd, ...env }), stdio: ['pipe', 'pipe', 'ignore'] });
    const waiting = new Map<number, (message: any) => void>();
    let buffer = '';
    child.stdout.on('data', chunk => {
        buffer += chunk;
        for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
            const line = buffer.slice(0, end);
            buffer = buffer.slice(end + 1);
            try {
                const message = JSON.parse(line);
                waiting.get(message.id)?.(message);
            } catch {
                // not a protocol line
            }
        }
    });
    let id = 0;
    const request = (method: string, params: unknown) => new Promise<any>(done => {
        waiting.set(++id, done);
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
    try {
        await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'profile-isolation-test', version: '0' } });
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
        const texts: string[] = [];
        for (const [name, args] of calls) {
            const reply = await request('tools/call', { name, arguments: { cwd, ...args } });
            texts.push((reply.result?.content ?? []).map((c: { text?: string }) => c.text ?? '').join('\n') || JSON.stringify(reply.error));
        }
        return texts;
    } finally {
        child.kill();
    }
}
