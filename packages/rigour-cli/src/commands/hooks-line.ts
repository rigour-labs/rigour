/** The command line each hook runs, for every agent: Rigour through its launcher (hook-cli.ts), then the hook's own subcommand. */
import { cliCommandLine, localCli, npxCli, repoCli, type CliCommand } from './hook-cli.js';
import type { CheckerCommandSpec } from './hooks-types.js';

/** `hooks check` run by `cli`: the repository's committed launcher (a committed hook) unless told otherwise (hook-cli.ts). */
export function resolveCheckerCommand(cli: CliCommand = repoCli()): CheckerCommandSpec {
    return { command: cli.command, args: [...cli.args, 'hooks', 'check'] };
}

/**
 * This CLI, pinned to its version, through npx (`npx --yes @rigour-labs/cli@6.6.6`): the line a personal install gives
 * for a tracked script it does not write, which runs on every clone without the repository's launcher.
 */
export function pinnedCliCommand(): string {
    return cliCommandLine(npxCli());
}

/** How a hook a team commits runs Rigour: the repository's committed launcher (launcher.ts). */
export function repoCliCommand(): string {
    return cliCommandLine(repoCli());
}

/** This CLI as a hook only this machine reads runs it: the installed one setup ran from (or `repo`'s own), else npx. */
export function localCliCommand(repo?: string): string {
    return cliCommandLine(localCli(repo));
}

/** The stop hook: same pinned CLI, `hooks stop` instead of `hooks check`. */
export function stopHookCommand(checker: CheckerCommandSpec, tool: 'claude' | 'cursor'): string {
    const args = checker.args[checker.args.length - 1] === 'check' ? [...checker.args.slice(0, -1), 'stop'] : [...checker.args, 'stop'];
    return checkerToShellCommand({ command: checker.command, args: [...args, '--tool', tool] });
}

/** A briefing hook: the checker command with `brief` (or `brief-file`) in place of `check`. */
export function briefHookCommand(checker: CheckerCommandSpec, command: 'brief' | 'brief-file' = 'brief'): string {
    const args = checker.args[checker.args.length - 1] === 'check' ? [...checker.args.slice(0, -1), command] : [...checker.args, command];
    return checkerToShellCommand({ command: checker.command, args });
}

/** The push gate: same pinned CLI, `hooks push`. */
export function pushHookCommand(checker: CheckerCommandSpec): string {
    const args = checker.args[checker.args.length - 1] === 'check' ? [...checker.args.slice(0, -1), 'push'] : [...checker.args, 'push'];
    // A plain command, which bash, PowerShell and cmd all run: the CLI passes every non-push command through itself.
    return checkerToShellCommand({ command: checker.command, args: [...args, '--stdin'] });
}

export function checkerToShellCommand(spec: CheckerCommandSpec): string {
    return cliCommandLine(spec);
}

/** The one command that does everything at a moment (hooks-run.ts), for an agent whose every hook runs it. */
export function runHookCommand(checker: CheckerCommandSpec, tool: 'claude' | 'codex' | 'cursor', opts: { block?: boolean; dlp?: boolean; brief?: boolean } = {}): string {
    const flags = [...(opts.block ? ['--block'] : []), ...(opts.dlp === false ? ['--no-dlp'] : []), ...(opts.brief === false ? ['--no-brief'] : [])];
    return checkerToShellCommand({ command: checker.command, args: [...checker.args.slice(0, -1), 'run', '--tool', tool, ...flags] });
}
