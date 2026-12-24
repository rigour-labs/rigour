/**
 * Writes a file whole or not at all: beside it first, then renamed over it, so a reader never sees half of one and a
 * killed process leaves the old one as it was.
 */
import fs from 'fs';
import path from 'path';

/** A writer's own copy this old was left by a process that was killed. */
const LEFT_BEHIND_MS = 60 * 60 * 1000;

export function writeWhole(file: string, text: string): void {
    const temp = `${file}.${process.pid}.tmp`;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try {
        fs.writeFileSync(temp, text);
        fs.renameSync(temp, file);
    } catch (error) {
        fs.rmSync(temp, { force: true });
        throw error;
    }
    dropLeftBehind(file);
}

function dropLeftBehind(file: string): void {
    const dir = path.dirname(file);
    const own = `${path.basename(file)}.`;
    for (const name of fs.readdirSync(dir)) {
        if (!name.startsWith(own) || !/\.\d+\.tmp$/.test(name)) continue;
        try {
            if (Date.now() - fs.statSync(path.join(dir, name)).mtimeMs > LEFT_BEHIND_MS) fs.rmSync(path.join(dir, name), { force: true });
        } catch {
            // Its writer finished meanwhile.
        }
    }
}
