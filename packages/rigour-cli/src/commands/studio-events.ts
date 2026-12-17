import { open } from 'node:fs/promises';

const HISTORY_BYTES = 512 * 1024;
const HISTORY_LINES = 200;

/** Each Studio connection reads its own snapshot, then follows complete appended records. */
export function followStudioEvents(filePath: string): () => Promise<string[]> {
    let cursor: { dev: number; ino: number; offset: number } | undefined;
    return async () => {
        const file = await open(filePath, 'r');
        try {
            const { dev, ino, size } = await file.stat();
            const follow = cursor && cursor.dev === dev && cursor.ino === ino && cursor.offset <= size
                ? cursor
                : undefined;
            const start = follow?.offset ?? Math.max(0, size - HISTORY_BYTES);
            if (start === size) {
                cursor = { dev, ino, offset: start };
                return [];
            }
            // Include the preceding byte on a clipped history read to detect a line boundary.
            const readStart = !follow && start > 0 ? start - 1 : start;
            const buffer = Buffer.alloc(size - readStart);
            const { bytesRead } = await file.read(buffer, 0, buffer.length, readStart);
            const end = buffer.subarray(0, bytesRead).lastIndexOf(10);
            if (end === -1) return [];
            const first = readStart !== start ? buffer.indexOf(10) + 1 : 0;
            const lines = buffer.toString('utf8', first, end).split('\n').filter(line => line.trim());
            cursor = { dev, ino, offset: readStart + end + 1 };
            return follow ? lines : lines.slice(-HISTORY_LINES);
        } finally {
            await file.close();
        }
    };
}
