/**
 * Whether a prompt starts one of the agents' own reviews, and of what change.
 *
 *   - Codex: `/review` and `codex review` send their reviewer a prompt Codex writes itself, which names the commits. It is
 *     told apart by that wording (codex-rs/prompts/src/review_request.rs); its documentation does not describe it.
 *   - Claude Code: `/code-review`, or its alias `/review`, reaches the prompt hook as the person typed it. The review
 *     itself runs in a helper, which does not see what the main conversation was told.
 */
import fs from 'fs';
import path from 'path';
import { defaultBaseRef, type ReviewedChange } from '@rigour-labs/core';
import type { AgentTool } from './event.js';

const SHA = '[0-9a-f]{7,64}';
const CODEX_BASE = new RegExp(`^Review the code changes against the base branch '([^']+)'\\.(?: The merge base commit for this comparison is (${SHA})\\.)?`);
const CODEX_COMMIT = new RegExp(`^Review the code changes introduced by commit (${SHA})\\b`);
const CODEX_WORK = /^Review the current code changes \(staged, unstaged, and untracked files\)/;
const CLAUDE_REVIEW = /^\s*\/(?:code-review|review)(?:\s+([\s\S]*))?$/;
/** Before the target: how thorough, and flags, one of which takes a value. */
const CLAUDE_OPTIONS = /^(?:(?:low|medium|high|xhigh|max)\b|--max-findings[ =]\S+|--[\w-]+(?:=\S*)?)\s*/;
/** One word a git range can be: never an option. */
const RANGE = /^[^\s-]\S*\.\.\.?\S*$/;

function fromCodex(prompt: string): ReviewedChange | undefined {
    const against = CODEX_BASE.exec(prompt);
    if (against) return { mode: 'base', base: against[2] ?? against[1] };
    const commit = CODEX_COMMIT.exec(prompt)?.[1];
    if (commit) return { mode: 'commits', range: `${commit}^..${commit}` };
    return CODEX_WORK.test(prompt) ? { mode: 'working' } : undefined;
}

function fromClaude(prompt: string, root: string): ReviewedChange | undefined {
    const typed = CLAUDE_REVIEW.exec(prompt);
    if (!typed) return undefined;
    let target = (typed[1] ?? '').trim();
    if (/^ultra\b/.test(target)) return undefined; // runs in the cloud, where no hook of this machine does
    while (CLAUDE_OPTIONS.test(target)) target = target.replace(CLAUDE_OPTIONS, '');
    if (RANGE.test(target)) return { mode: 'commits', range: target };
    const base = defaultBaseRef(root);
    const branch: ReviewedChange = base ? { mode: 'base', base } : { mode: 'working' };
    if (!target) return branch;
    // A pull request, another branch, or words: which commits those are is not known here.
    return fs.existsSync(path.join(root, target)) && !path.relative(root, path.join(root, target)).startsWith('..') ? { ...branch, under: target.split(path.sep).join('/') } : undefined;
}

export const reviewedBy = (tool: AgentTool, prompt: string, root: string): ReviewedChange | undefined =>
    (tool === 'codex' ? fromCodex(prompt) : tool === 'claude' ? fromClaude(prompt, root) : undefined);
