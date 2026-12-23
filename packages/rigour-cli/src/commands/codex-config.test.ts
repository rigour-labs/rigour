import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { removeCodexMcp, withCodexServer } from './codex-config.js';

const SERVER = { command: 'npx', args: ['-y', '@rigour-labs/mcp@7.6.1'] };
const PERSONS = 'model = "gpt-5.6" # mine\n\n[mcp_servers.docs]\ncommand = "docs-mcp"\n\n[tui]\nnotifications = true\n';

/** The file's text once Rigour's server is out of it; undefined when nothing in it is Rigour's. */
function withoutCodexServer(text: string): string | undefined {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'codex-config-')), 'config.toml');
    fs.writeFileSync(file, text);
    const removal = removeCodexMcp(file, false);
    removal?.run();
    return removal && fs.readFileSync(file, 'utf8');
}

describe("Rigour's server in Codex's config.toml", () => {
    it.each([
        ['a file with other servers and comments', PERSONS],
        ['one that ends without a line break', PERSONS.trimEnd()],
        ['one with Windows line ends', PERSONS.replace(/\n/g, '\r\n')],
        ['one that ends in blank lines', `${PERSONS}\n\n`],
        ['an empty one', ''],
    ])('goes in at the end of %s, and comes out leaving it as it was, to the byte', (_name, before) => {
        const { text, state } = withCodexServer(before, SERVER);
        expect(state).toBe('added');
        expect(text.startsWith(before)).toBe(true);
        expect(text).toMatch(/\[mcp_servers\.rigour\]\r?\ncommand = "npx"\r?\nargs = \["-y", "@rigour-labs\/mcp@7\.6\.1"\]\r?\n$/);
        expect(withCodexServer(text, SERVER)).toEqual({ text, state: 'present' });
        expect(withoutCodexServer(text)).toBe(before);
    });

    it('moves only the version, and keeps what the person added to the entry and after it', () => {
        const old = `${PERSONS}\n[mcp_servers.rigour]\ncommand = "npx"\nargs = ["-y", "@rigour-labs/mcp@7.5.0"]\nstartup_timeout_sec = 30\n\n[mcp_servers.rigour.env]\nRIGOUR_CWD = "."\n\n[profiles.fast]\nmodel = "gpt-5.6-mini"\n`;
        const { text, state } = withCodexServer(old, SERVER);
        expect(state).toBe('updated');
        expect(text).toBe(old.replace('7.5.0', '7.6.1'));
        expect(withoutCodexServer(text)).toBe(`${PERSONS}\n[profiles.fast]\nmodel = "gpt-5.6-mini"\n`);
    });

    it('leaves an entry the person wrote, another server of the name, and servers written as one value', () => {
        const own = '[mcp_servers.rigour]\ncommand = "node"\nargs = ["/work/rigour-mcp/dist/index.js"]\n';
        expect(withCodexServer(own, SERVER)).toEqual({ text: own, state: 'present' });
        const others = '[mcp_servers."rigour"]\ncommand = "rigour-the-database"\n';
        expect(withCodexServer(others, SERVER)).toEqual({ text: others, state: 'taken' });
        expect(withoutCodexServer(others)).toBeUndefined();
        const inline = 'mcp_servers = { docs = { command = "docs-mcp" } }\n';
        expect(withCodexServer(inline, SERVER)).toEqual({ text: inline, state: 'inline' });
    });

    it('writes a Windows path as TOML reads it', () => {
        expect(withCodexServer('', { command: 'node', args: ['C:\\Users\\pat\\rigour-mcp\\dist\\index.js'] }).text).toContain('args = ["C:\\\\Users\\\\pat\\\\rigour-mcp\\\\dist\\\\index.js"]');
    });
});
