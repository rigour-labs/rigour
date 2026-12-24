import fs from 'fs';
import path from 'path';

/** The real path; for a path that does not exist yet, its nearest existing parent's real path plus the rest. */
export function realPathTo(target: string): string {
    const absolute = path.resolve(target);
    try {
        return fs.realpathSync.native(absolute);
    } catch {
        const parent = path.dirname(absolute);
        return parent === absolute ? absolute : path.join(realPathTo(parent), path.basename(absolute));
    }
}
