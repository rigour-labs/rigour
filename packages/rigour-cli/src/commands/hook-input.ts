/**
 * What every agent hook reads first: the payload on stdin, and the repository it runs for. `--if-enabled` (the machine
 * hooks of a personal install) answers here, in the CLI, what a `sh -c` guard used to answer in the shell: a guard only
 * a POSIX shell could run, so on Windows without Git Bash (Claude Code then runs hooks in PowerShell) every hook failed.
 */
import { readAgentEvent } from '../agents/event.js';
import { cursorHasItsOwn } from '../agents/in-cursor.js';
import { enabledHere } from './personal.js';
import { hookRepository } from '../hook-target.js';

let stdin: { from: NodeJS.ReadStream; text: Promise<string> } | undefined;

/** The payload bin.ts already read from stdin to find the hook's repository: the command reads it from here. */
export function presetHookStdin(text: string): void {
    stdin = { from: process.stdin, text: Promise.resolve(text) };
}

/** The hook payload on stdin, read once per stream: `--if-enabled` reads it to find the repository, then the command. */
export function hookStdin(): Promise<string> {
    if (stdin?.from === process.stdin) return stdin.text;
    stdin = { from: process.stdin, text: (async () => {
        if (process.stdin.isTTY) return '';
        const chunks: Buffer[] = [];
        for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
        return Buffer.concat(chunks).toString('utf8');
    })() };
    return stdin.text;
}

/**
 * `--if-enabled`: run the hook only in a repository `rigour setup` switched on, from that repository's directory.
 * Elsewhere it exits 0 and writes nothing, since an agent may read any output as the hook's answer.
 */
export async function runOnlyIfEnabled(): Promise<void> {
    const dir = hookRepository(await hookStdin(), true, process.env, process.cwd());
    if (!enabledHere(dir)) process.exit(0);
    try {
        process.chdir(dir);
    } catch {
        process.exit(0); // the directory went away: nothing to check
    }
}

/**
 * Cursor also runs the hooks written for Claude Code. Where Rigour's own hooks are in Cursor's config, one of Claude
 * Code's says and does nothing there: each moment would be checked and briefed twice.
 */
export async function leaveToCursorsOwn(command: string, tool: unknown): Promise<void> {
    if (tool === 'cursor' || !['run', 'brief', 'brief-file', 'stop', 'push', 'check'].includes(command)) return;
    const event = readAgentEvent(await hookStdin(), process.cwd());
    if (event?.tool === 'cursor' && cursorHasItsOwn(command, event)) process.exit(0);
}
