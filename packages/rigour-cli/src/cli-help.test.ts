import { Command } from 'commander';
import { describe, expect, it } from 'vitest';
import { configureHelp } from './cli-help.js';

function program(): Command {
    const p = new Command('rigour');
    // Registered in an order unlike the help's, as cli.ts does.
    for (const name of ['firewall', 'studio', 'brain', 'check', 'setup', 'doctor', 'review', 'export-training-sites', 'dismiss', 'learn', 'hooks', 'brief', 'uninstall', 'scan']) {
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
    it('leads with setup, brief, review, learn, dismiss, doctor and uninstall, and says how to see the rest', () => {
        const p = program();
        configureHelp(p, ['node', 'rigour', '--help']);
        const text = p.helpInformation() + '\n';
        expect(listed(text)).toEqual(['setup', 'brief', 'review', 'learn', 'dismiss', 'doctor', 'uninstall', 'studio', 'help']);
        expect(text).not.toMatch(/\n\s+(check|firewall|brain|export-training-sites|hooks)\b/);
    });

    it('lists every command with --all, experimental and internal ones last and marked, and drops the flag before parsing', () => {
        const p = program();
        const argv = configureHelp(p, ['node', 'rigour', 'help', '--all']);
        expect(argv).toEqual(['node', 'rigour', 'help']);
        const text = p.helpInformation();
        const names = listed(text);
        expect(names.slice(0, 8)).toEqual(['setup', 'brief', 'review', 'learn', 'dismiss', 'doctor', 'uninstall', 'studio']);
        // help, then the rest in registration order, then experimental, then internal.
        expect(names.slice(8)).toEqual(['help', 'check', 'scan', 'firewall', 'brain', 'export-training-sites', 'hooks']);
        expect(names).toContain('check');
        expect(text).toMatch(/firewall\s+\(experimental\) firewall does its thing/);
        expect(text).toMatch(/export-training-sites\s+\(internal\) export-training-sites does its thing/);
    });

    it('keeps every command runnable: hidden from the main help, still registered', () => {
        const p = program();
        configureHelp(p, ['node', 'rigour', '--help']);
        expect(p.commands.map(c => c.name())).toContain('firewall');
    });

    it('leaves --all alone for any other command', () => {
        expect(configureHelp(program(), ['node', 'rigour', 'review', '--all'])).toEqual(['node', 'rigour', 'review', '--all']);
    });
});
