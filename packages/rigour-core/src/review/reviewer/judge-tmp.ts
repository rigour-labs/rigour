/**
 * Where a judge's temporary base goes (throwaway-copy.ts): short enough on Unix that Claude Code uses it as the TMPDIR
 * of the commands it runs, and in the system's temporary directory on Windows, which has no /tmp.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';

/** The longest TMPDIR Claude Code uses as given, `<tmp>/claude-<uid>`: a Unix socket's path must fit under it. */
const CLAUDE_TMPDIR_MAX = 30;

/**
 * Where a judge's temporary base is made: `<os.tmpdir()>/rgr-`, when that keeps Claude Code's `<base>/claude-<uid>`
 * within its 30 bytes (and always on Windows, which has no /tmp and no such limit); else `/tmp/rgr-` on a Unix whose
 * temporary directory is longer (macOS's /var/folders/…), so the judge still gets a TMPDIR of its own.
 */
export function judgeTmpPrefix(platform: NodeJS.Platform = process.platform, tmpdir: string = os.tmpdir(), uid: number = process.getuid?.() ?? 0, exists: (dir: string) => boolean = fs.existsSync): string {
    if (platform === 'win32') return path.win32.join(tmpdir, 'rgr-');
    const base = tmpdir.replace(/\/+$/, '') || '/';
    const longest = path.posix.join(base, 'rgr-XXXXXX', `claude-${uid}`);
    return longest.length <= CLAUDE_TMPDIR_MAX || !exists('/tmp') ? path.posix.join(base, 'rgr-') : '/tmp/rgr-';
}
