import { describe, expect, it } from 'vitest';
import { workerHeapMb } from './worker-heap.js';

const GB = 1024 * 1024 * 1024;

describe("the typed checks worker's heap limit", () => {
    it("is Node's own limit, never a lower one: what a review in one process could use before", () => {
        expect(workerHeapMb({ env: {}, nodeLimitBytes: 4 * GB, memoryBytes: 16 * GB })).toBe(4096);
    });

    it('follows a larger --max-old-space-size a person set in NODE_OPTIONS, in either spelling', () => {
        expect(workerHeapMb({ env: { NODE_OPTIONS: '--max-old-space-size=6000' }, nodeLimitBytes: 4 * GB, memoryBytes: 16 * GB })).toBe(6000);
        expect(workerHeapMb({ env: { NODE_OPTIONS: '--enable-source-maps --max-old-space-size 8192' }, nodeLimitBytes: 4 * GB, memoryBytes: 16 * GB })).toBe(8192);
        expect(workerHeapMb({ env: { NODE_OPTIONS: '--max-old-space-size=1024' }, nodeLimitBytes: 4 * GB, memoryBytes: 16 * GB })).toBe(4096);
    });

    it('is never more than the memory the machine or its container has', () => {
        expect(workerHeapMb({ env: { NODE_OPTIONS: '--max-old-space-size=6000' }, nodeLimitBytes: 4 * GB, memoryBytes: 2 * GB })).toBe(2048);
    });
});
