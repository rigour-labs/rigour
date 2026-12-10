/**
 * Whether `rigour review` keeps its scan in the person's local store (~/.rigour/rigour.db: scans, findings, patterns
 * and their decay). Only for their own project: never an independent review (someone else's change, judged as it
 * stands), nor a checkout Rigour is not set up in (no rigour.yml: a clone being looked at, not worked on).
 */
import { configSource } from './review-config.js';

export function keepsReviewRecord(cwd: string, options: { config?: string; independent?: boolean }): boolean {
    return !options.independent && configSource(cwd, options) !== 'defaults';
}
