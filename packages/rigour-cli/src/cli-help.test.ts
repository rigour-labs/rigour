import { Command } from 'commander';
import { describe, expect, it } from 'vitest';
import { configureHelp, isBareInvocation, TAGLINE, welcomeText } from './cli-help.js';

function program(): Command {
    const p = new Command('rigour');
    // Registered in an order unlike the help's, as cli.ts does.
    for (const name of ['firewall', 'studio', 'brain', 'check', 'setup', 'doctor', 'review', 'export-training-sites', 'dismiss', 'learn', 'hooks', 'brief', 'uninstall', 'demo', 'scan']) {
        p.command(name).description(`${name} does its thing`);
    }
    return p;
}

/** The command names, in the order the help lists them. */
function listed(text: string): string[] {
    const commands = text.split('Commands:\n')[1] ?? '';
    return [...commands.matchAll(/^ {2}([a-z-]+)/gm)].map(m => m[1]);
}

describe('rigour help', () => {
    it('leads with demo, then setup, brief, review, learn, dismiss, doctor and uninstall, and says how to see the rest', () => {
        const p = program();
        configureHelp(p, ['node', 'rigour', '--help']);
        const text = p.helpInformation() + '\n';
        expect(listed(text)).toEqual(['demo', 'setup', 'brief', 'review', 'learn', 'dismiss', 'doctor', 'uninstall', 'studio', 'help']);
        expect(text).not.toMatch(/\n\s+(check|firewall|brain|export-training-sites|hooks)\b/);
    });

    it('lists every command with --all, experimental and internal ones last and marked, and drops the flag before parsing', () => {
        const p = program();
        const argv = configureHelp(p, ['node', 'rigour', 'help', '--all']);
        expect(argv).toEqual(['node', 'rigour', 'help']);
        const text = p.helpInformation();
        const names = listed(text);
        expect(names.slice(0, 9)).toEqual(['demo', 'setup', 'brief', 'review', 'learn', 'dismiss', 'doctor', 'uninstall', 'studio']);
        // help, then the rest in registration order, then experimental, then internal.
        expect(names.slice(9)).toEqual(['help', 'check', 'hooks', 'scan', 'firewall', 'brain', 'export-training-sites']);
        expect(names).toContain('check');
        expect(text).toMatch(/firewall\s+\(experimental\) firewall does its thing/);
        expect(text).toMatch(/export-training-sites\s+\(internal\) export-training-sites does its thing/);
        // People run `rigour hooks selftest`: listed, never marked internal.
        expect(text).toMatch(/\n {2}hooks\s+hooks does its thing/);
    });

    it('keeps every command runnable: hidden from the main help, still registered', () => {
        const p = program();
        configureHelp(p, ['node', 'rigour', '--help']);
        expect(p.commands.map(c => c.name())).toContain('firewall');
    });

    it('ends with where the docs are, with --all too', () => {
        for (const argv of [['node', 'rigour', '--help'], ['node', 'rigour', 'help', '--all']]) {
            const p = program();
            let text = '';
            p.configureOutput({ writeOut: chunk => { text += chunk; } });
            configureHelp(p, argv);
            p.outputHelp();
            expect(text.trimEnd().split('\n').pop()).toBe('Docs: https://github.com/rigour-labs/rigour/tree/main/docs');
        }
    });

    it('leaves --all alone for any other command', () => {
        expect(configureHelp(program(), ['node', 'rigour', 'review', '--all'])).toEqual(['node', 'rigour', 'review', '--all']);
    });
});

describe('rigour with no command', () => {
    it('is the bare invocation only when nothing follows the program name', () => {
        expect(isBareInvocation(['node', 'rigour'])).toBe(true);
        expect(isBareInvocation(['node', 'rigour', '--help'])).toBe(false);
        expect(isBareInvocation(['node', 'rigour', 'review'])).toBe(false);
    });

    it("says what Rigour does in the README's words, then three first commands and where the docs are", () => {
        const text = welcomeText('origin/main');
        expect(text.split('\n')[0]).toBe(TAGLINE);
        expect(TAGLINE).toMatch(/^Rigour briefs your coding agent before it edits, using your team's own review history/);
        expect(text).toMatch(/^ {2}rigour demo\s/m);
        expect(text).toMatch(/^ {2}rigour brief "<task>"\s/m);
        expect(text).toMatch(/^ {2}rigour review --base origin\/main\s/m);
        expect(text).toContain('https://github.com/rigour-labs/rigour#readme');
        expect(text).not.toMatch(/Quality Gate Loop/);
    });

    it('names a placeholder when the default branch is not known', () => {
        expect(welcomeText(undefined)).toContain('rigour review --base <your default branch>');
    });
});
