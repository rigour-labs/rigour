import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { keepsReviewRecord } from './review-record.js';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-record-')); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('keepsReviewRecord', () => {
    it('keeps a review of a project Rigour is set up in', () => {
        fs.writeFileSync(path.join(dir, 'rigour.yml'), 'version: 1\n');
        expect(keepsReviewRecord(dir, {})).toBe(true);
    });

    it('keeps nothing for an independent review, even of a set-up project', () => {
        fs.writeFileSync(path.join(dir, 'rigour.yml'), 'version: 1\n');
        expect(keepsReviewRecord(dir, { independent: true })).toBe(false);
    });

    it('keeps nothing for a checkout with no rigour.yml: a clone being looked at', () => {
        expect(keepsReviewRecord(dir, {})).toBe(false);
    });
});
