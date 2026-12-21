/**
 * What `rigour --help` lists: the commands of everyday use, in the order a person meets them. Every other command
 * still works and is listed by `rigour help --all`, where experimental and internal ones come last and say so.
 */
import { Help, type Command } from 'commander';

/** The everyday commands, in the order the main help lists them: the demo first, as a person's first try. */
const EVERYDAY_COMMANDS = ['demo', 'setup', 'brief', 'review', 'learn', 'dismiss', 'doctor', 'uninstall', 'studio'];

/** What Rigour is, in the README's words: the first line of `rigour --help` and of `rigour` alone. */
export const TAGLINE = "Rigour briefs your coding agent before it edits, using your team's own review history, then reviews the change and learns a rule from each fix.";

/** Where the documentation starts. */
const DOCS_URL = 'https://github.com/rigour-labs/rigour#readme';

/** Every guide, the folder the README links to: the last line of `rigour --help`. */
const DOCS_INDEX_URL = 'https://github.com/rigour-labs/rigour/tree/main/docs';

/**
 * The review command to try on a branch, against this repository's default branch when git knows it (`origin/main`).
 * `rigour`: how Rigour is run (`npx @rigour-labs/cli` where nothing is installed).
 */
export function reviewCommandFor(base: string | undefined, rigour = 'rigour'): string {
    return `${rigour} review --base ${base ?? '<your default branch>'}`;
}

/**
 * What `rigour` alone prints: what it does and the three commands to try first. `base` is this repository's default
 * branch when git knows it (`origin/main`), so the review line can be run as printed.
 */
export function welcomeText(base: string | undefined): string {
    const review = reviewCommandFor(base);
    const rows: Array<[string, string]> = [
        ['rigour demo', 'the whole loop on a sample project, in a temporary folder'],
        ['rigour brief "<task>"', 'what an agent should know before it edits here'],
        [review, 'review your branch before you push'],
    ];
    const width = Math.max(...rows.map(([command]) => command.length));
    return [
        TAGLINE,
        '',
        'Try:',
        ...rows.map(([command, what]) => `  ${command.padEnd(width)}   ${what}`),
        '',
        'Set it up for your agents: rigour setup. Every command: rigour --help.',
        `Docs: ${DOCS_URL}`,
    ].join('\n');
}

/** `rigour` with no command and no option: the welcome, not the help (and exit 0). */
export function isBareInvocation(argv: string[]): boolean {
    return argv.slice(2).length === 0;
}

/** Still being shaped: they work, but are not part of the everyday loop. */
const EXPERIMENTAL_COMMANDS = new Set(['firewall', 'brain']);

/**
 * Run by CI jobs or Rigour's own model-training tools rather than typed by a person. `hooks` is not among them: people
 * run `rigour hooks selftest` to prove the push gate.
 */
const INTERNAL_COMMANDS = new Set(['review-post', 'review-export', 'review-import', 'export-training-sites', 'export-review-context', 'scan-rules']);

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
    const more = all ? [] : ['Every command, experimental and internal ones too: rigour help --all'];
    program.addHelpText('after', ['', ...more, `Docs: ${DOCS_INDEX_URL}`].join('\n'));
    return all ? argv.filter(arg => arg !== '--all') : argv;
}
