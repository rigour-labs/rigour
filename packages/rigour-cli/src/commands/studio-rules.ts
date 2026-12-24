/**
 * Studio's page on the team's written rules: each one, what breaking it does, how it gets checked, and the breaks people
 * accepted. A change is written to rigour.yml in the working tree for the team to commit; a rule's words are changed in
 * its own file, which every agent reads.
 */
import fs from 'fs';
import path from 'path';
import { agentRunning, countedOverrides, overrideRule, type RuleOverride } from '@rigour-labs/core';
import { decider } from './git-identity.js';
import { listRules, setRule, type ListedRule, type SetRule } from './rules.js';

export interface StudioRules {
    rules: ListedRule[];
    accepted: Array<Pick<RuleOverride, 'key' | 'text' | 'source' | 'file' | 'code' | 'reason' | 'by' | 'at'>>;
    /** Whether a rigour.yml is there: creating one makes this the team's setup, so Studio asks first. */
    teamFile: boolean;
}

/** Throws where a decision is not a person's to make here. The page's key proves someone read the link the terminal printed. An agent that started Studio read it too, so that Studio decides nothing for a person. */
export function mustBeAPersons(env: NodeJS.ProcessEnv = process.env): void {
    const agent = agentRunning(env);
    if (agent) throw new Error(`This Studio was started by ${agent}, and this is a person's decision. Start it yourself: rigour studio, in your own terminal.`);
}

/**
 * Why this Studio decides nothing for a person, or undefined when it may: asked of every write that is a decision.
 * Besides an agent's own Studio, one nobody started at a terminal: an agent that hides what it is still has none.
 */
export function whyNotAPersons(terminal: boolean, env: NodeJS.ProcessEnv = process.env): string | undefined {
    try {
        mustBeAPersons(env);
    } catch (error) {
        return (error as Error).message;
    }
    return terminal ? undefined : 'This Studio was not started at a terminal, so it cannot tell that a person is deciding. Start it yourself: rigour studio, in your own terminal.';
}

export function loadStudioRules(cwd: string): StudioRules {
    const accepted = [...countedOverrides(cwd).values()].map(({ key, text, source, file, code, reason, by, at }) => ({ key, text, source, file, code, reason, by, at }));
    return { rules: listRules(cwd), accepted, teamFile: fs.existsSync(path.join(cwd, 'rigour.yml')) };
}

export function saveStudioRule(cwd: string, body: SetRule): StudioRules & { diff: string } {
    mustBeAPersons();
    const { diff } = setRule(cwd, body);
    return { ...loadStudioRules(cwd), diff };
}

export function overrideFromStudio(cwd: string, key: string, reason: string): { success: true } {
    mustBeAPersons();
    overrideRule(cwd, key, reason, decider(cwd));
    return { success: true };
}
