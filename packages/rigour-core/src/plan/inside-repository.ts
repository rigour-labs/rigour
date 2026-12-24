/**
 * Whether a path an agent named, from the repository's top, is a place in it: a proof copies what is named and takes away
 * what is gone, so a `../` or a folder that is a link to elsewhere would reach outside.
 */
import fs from 'fs';
import path from 'path';

export function insideRepository(top: string, file: string): boolean {
    if (!file || path.isAbsolute(file) || path.win32.isAbsolute(file) || /^[A-Za-z]:/.test(file) || file.split(/[\\/]/).includes('..')) return false;
    let folder = path.dirname(path.join(top, file));
    while (!fs.existsSync(folder) && folder.length > top.length) folder = path.dirname(folder);
    try {
        const [root, at] = [fs.realpathSync.native(top), fs.realpathSync.native(folder)];
        return at === root || at.startsWith(root + path.sep);
    } catch {
        return false;
    }
}
