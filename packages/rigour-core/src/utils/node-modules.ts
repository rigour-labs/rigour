/**
 * Whether a checkout's node_modules can be read as what its install produced. An independent or CI review judges a
 * pull request, which can commit a node_modules (a package that makes an invented import resolve) or a link that
 * points it anywhere: there a node_modules that git tracks, or that is a link, is the change's own content, and
 * the review treats the checkout as having none (it then reads the lockfile, and says what it could not judge).
 */
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';

const GIT_TIMEOUT_MS = 10_000;

/** `untrusted`: an independent or CI review. On a person's own machine any node_modules is theirs. */
export function installedNodeModules(cwd: string, untrusted: boolean): boolean {
    const dir = path.join(cwd, 'node_modules');
    let stat: fs.Stats;
    try { stat = fs.lstatSync(dir); } catch { return false; }
    if (!untrusted) return stat.isDirectory() || fs.existsSync(dir);
    if (stat.isSymbolicLink() || !stat.isDirectory()) return false;
    try {
        // The name as the filesystem holds it: on a case-insensitive one a committed Node_Modules answers to node_modules.
        const real = fs.realpathSync.native(dir);
        if (path.basename(real) !== 'node_modules' || path.dirname(real) !== fs.realpathSync.native(cwd)) return false;
    } catch {
        return false;
    }
    // Any case: git's own matching is case-sensitive even where the filesystem is not.
    const tracked = spawnSync('git', ['ls-files', '-z', '--', ':(icase)node_modules'], { cwd, encoding: 'utf8', timeout: GIT_TIMEOUT_MS, maxBuffer: 1024 * 1024 });
    // Git could not say (not a repository, a timeout): not known to be the install's, so not read.
    return tracked.status === 0 && tracked.stdout.length === 0;
}
