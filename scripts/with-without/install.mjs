/**
 * The Rigour under test. From two packed tarballs (`pnpm pack` in packages/rigour-core and packages/rigour-cli) it is
 * installed once into a folder of its own, never globally; a folder of a checkout that is built is used where it is.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { cleanEnv, must } from './exec.mjs';

const read = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return undefined; } };

/** Where the CLI in `folder` starts, and the core it runs with. */
function found(folder) {
    const cli = path.join(folder, 'dist', 'bin.js');
    const core = [path.join(folder, 'node_modules', '@rigour-labs', 'core'), path.join(folder, '..', 'core')].map(dir => path.join(dir, 'dist', 'index.js')).find(file => fs.existsSync(file));
    const { version, name } = read(path.join(folder, 'package.json')) ?? {};
    if (name !== '@rigour-labs/cli' || !fs.existsSync(cli) || !core) return undefined;
    return { cli: fs.realpathSync.native(cli), core: fs.realpathSync.native(core), version };
}

const digest = files => files.reduce((hash, file) => hash.update(fs.readFileSync(file)), createHash('sha256')).digest('hex').slice(0, 12);

/** `given`: the paths of --rigour. `area`: where an install goes; one that is there already is used again. */
export async function installRigour(given, area) {
    const paths = given.map(file => path.resolve(file));
    const absent = paths.find(file => !fs.existsSync(file));
    if (absent) throw new Error(`${absent} is not there.`);
    if (paths.length === 1 && fs.statSync(paths[0]).isDirectory()) {
        const built = found(paths[0]);
        if (!built) throw new Error(`${paths[0]} is not a built packages/rigour-cli (no dist/bin.js, or no core beside it).`);
        return { ...built, id: `${built.version} at ${built.cli}` };
    }
    // Both, or npm would fetch the published core for a CLI that was built here.
    if (paths.length !== 2 || !paths.every(file => /\.tgz$/.test(file))) throw new Error('Give --rigour twice: the packed CLI and the packed core (pnpm pack in each package).');
    const id = digest(paths);
    const home = path.join(area, `rigour-${id}`);
    const folder = path.join(home, 'node_modules', '@rigour-labs', 'cli');
    if (!found(folder)) {
        fs.mkdirSync(home, { recursive: true });
        fs.writeFileSync(path.join(home, 'package.json'), '{"private":true}\n');
        const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
        await must(npm, ['install', '--ignore-scripts', '--no-audit', '--no-fund', ...paths], { cwd: home, env: cleanEnv(), timeoutMs: 600_000, shell: process.platform === 'win32' });
    }
    const installed = found(folder);
    if (!installed) throw new Error(`npm installed no working Rigour into ${home}.`);
    return { ...installed, id: `${installed.version}, packed ${id}` };
}
