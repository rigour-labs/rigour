/**
 * The typed checks in a process of their own (bounded.ts starts it with a heap limit): the parent sends the change, this
 * runs typedChecks once and sends the result back. A program too big for the limit ends this process, never the review.
 */
import type { Config } from '../../types/index.js';
import type { LoadOptions } from './program.js';
import { typedChecks, type Redundancy } from './redundancy.js';

export interface TypedRequest { cwd: string; changedLines: Record<string, Set<number>>; config: Config; options: LoadOptions }
export type TypedReply = { result: Redundancy } | { crash: string };

process.once('message', (request: TypedRequest) => {
    let reply: TypedReply;
    try {
        reply = { result: typedChecks(request.cwd, request.changedLines, request.config, request.options) };
    } catch (error: any) {
        reply = { crash: String(error?.message ?? error) };
    }
    process.send!(reply, undefined, undefined, () => process.disconnect!());
});
