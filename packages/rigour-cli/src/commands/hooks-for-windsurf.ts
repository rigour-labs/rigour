/** Windsurf's hooks: `.windsurf/hooks.json` (hooks-for.ts puts them where Devin Desktop reads them). */
import { checkerToShellCommand } from './hooks-line.js';
import type { CheckerCommandSpec, GeneratedFile } from './hooks-types.js';
import { jsonText } from './json-file.js';

export function generateWindsurfHooks(checker: CheckerCommandSpec, block: boolean, dlp: boolean = true): GeneratedFile[] {
    const blockFlag = block ? ' --block' : '';
    const checkerCommand = checkerToShellCommand(checker);
    const hookEntries: Record<string, unknown[]> = {
        post_write_code: [{ command: `${checkerCommand} --stdin${blockFlag}` }],
    };
    if (dlp) {
        hookEntries.pre_write_code = [{ command: `${checkerCommand} --mode dlp --stdin` }];
    }
    const hooks = { version: 1, hooks: hookEntries };

    return [{
        path: '.windsurf/hooks.json',
        content: jsonText(hooks),
        description: dlp
            ? 'Windsurf hooks — post_write_code quality checks + pre_write_code DLP warnings'
            : 'Windsurf post_write_code hook config',
    }];
}
