/**
 * What `rigour --help` lists: the commands of everyday use, in the order a person meets them. Every other command
 * still works and is listed by `rigour help --all`, where experimental and internal ones come last and say so.
 */
import { Help, type Command } from 'commander';

/** The everyday commands, in the order the main help lists them. */
const EVERYDAY_COMMANDS = ['setup', 'brief', 'review', 'learn', 'dismiss', 'doctor', 'uninstall', 'studio'];

/** Still being shaped: they work, but are not part of the everyday loop. */
const EXPERIMENTAL_COMMANDS = new Set(['firewall', 'brain']);

/** Run by agents' hooks, CI jobs or Rigour's own model-training tools rather than typed by a person. */
const INTERNAL_COMMANDS = new Set(['hooks', 'review-post', 'review-export', 'review-import', 'export-training-sites', 'export-review-context', 'scan-rules']);

/** Where a command sits in the list: everyday first (in their own order), then the rest, then experimental, then internal. */
function rank(name: string): number {
    const everyday = EVERYDAY_COMMANDS.indexOf(name);
    if (everyday >= 0) return everyday;
    if (name === 'help') return EVERYDAY_COMMANDS.length;
    if (EXPERIMENTAL_COMMANDS.has(name)) return 1000;
    if (INTERNAL_COMMANDS.has(name)) return 2000;
    return 100;
}

/**
 * `rigour help --all` and `rigour --help --all` list every command. Returns argv without the
 * `--all` flag, which only means something to help.
 */
export function configureHelp(program: Command, argv: string[]): string[] {
    const asksForHelp = argv.slice(2).some(arg => arg === 'help' || arg === '--help' || arg === '-h');
    const all = asksForHelp && argv.includes('--all');
    const help = new Help();
    program.configureHelp({
        visibleCommands: (cmd) => {
            const listed = help.visibleCommands(cmd);
            if (cmd !== program) return listed;
            // A stable sort keeps the registration order within each rank.
            const ordered = [...listed].sort((a, b) => rank(a.name()) - rank(b.name()));
            return all ? ordered : ordered.filter(c => EVERYDAY_COMMANDS.includes(c.name()) || c.name() === 'help');
        },
        subcommandDescription: (cmd) => {
            const text = help.subcommandDescription(cmd);
            if (cmd.parent !== program) return text;
            if (EXPERIMENTAL_COMMANDS.has(cmd.name())) return `(experimental) ${text}`;
            if (INTERNAL_COMMANDS.has(cmd.name())) return `(internal) ${text}`;
            return text;
        },
    });
    if (!all) program.addHelpText('after', '\nEvery command, experimental and internal ones too: rigour help --all');
    return all ? argv.filter(arg => arg !== '--all') : argv;
}
