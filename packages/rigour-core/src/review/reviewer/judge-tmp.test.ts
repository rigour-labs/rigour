import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { judgeTmpPrefix } from './throwaway-copy.js';
import { claudeTmp } from './cli-leftovers.js';

describe("a judge's temporary base", () => {
    it("is in the system's temporary directory on Windows, never a /tmp that does not exist there", () => {
        expect(judgeTmpPrefix('win32', 'C:\\Users\\dev\\AppData\\Local\\Temp', 0)).toBe('C:\\Users\\dev\\AppData\\Local\\Temp\\rgr-');
    });

    it("is in TMPDIR on Unix when Claude Code's <base>/claude-<uid> still fits its 30 bytes", () => {
        expect(judgeTmpPrefix('linux', '/tmp', 1000, () => true)).toBe('/tmp/rgr-');
        expect(judgeTmpPrefix('linux', '/t/', 1000, () => true)).toBe('/t/rgr-');
    });

    it('falls back to /tmp on a Unix whose TMPDIR is long (macOS), so Claude Code still uses the private folder', () => {
        expect(judgeTmpPrefix('darwin', '/var/folders/xy/abcdefgh12345678/T', 501, () => true)).toBe('/tmp/rgr-');
        // No /tmp at all: the long TMPDIR it is.
        expect(judgeTmpPrefix('linux', '/very/long/temporary/directory', 1000, () => false)).toBe('/very/long/temporary/directory/rgr-');
    });
});

describe("Claude Code's own temporary folder", () => {
    it('defaults to /tmp on Unix and to the system temporary directory on Windows', () => {
        const uid = process.getuid?.() ?? 0;
        if (process.platform !== 'win32') expect(claudeTmp({}, 'linux')).toBe(path.join(fs.realpathSync('/tmp'), `claude-${uid}`));
        expect(claudeTmp({}, 'win32')).toBe(path.join(fs.realpathSync(os.tmpdir()), `claude-${uid}`));
    });
});
