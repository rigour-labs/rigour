/** Which hook files each agent gets: one generator per agent, and the paths they write. */
import { generateClaudeHooks } from './hooks-for-claude.js';
import { generateClineHooks } from './hooks-for-cline.js';
import { generateCodexHooks } from './hooks-for-codex.js';
import { generateCursorHooks } from './hooks-for-cursor.js';
import { generateWindsurfHooks } from './hooks-for-windsurf.js';
import { resolveCheckerCommand } from './hooks-line.js';
import type { CheckerCommandSpec, GeneratedFile, HookTool } from './hooks-types.js';
import { jsonText } from './json-file.js';
import { REPO_LAUNCHER } from './launcher.js';
import { DEVIN_HOOKS, WINDSURF_HOOKS, windsurfHooksPath } from './windsurf-hooks.js';

export const GENERATORS: Record<HookTool, (checker: CheckerCommandSpec, block: boolean, dlp?: boolean, brief?: boolean) => GeneratedFile[]> = {
    claude: generateClaudeHooks,
    codex: generateCodexHooks,
    cursor: generateCursorHooks,
    cline: generateClineHooks,
    windsurf: generateWindsurfHooks,
};

/** Every project file Rigour's hooks are written to, for every agent: what a team commits when it installs Rigour. */
export function projectHookPaths(): string[] {
    const checker = resolveCheckerCommand();
    return [...new Set([...(Object.keys(GENERATORS) as HookTool[]).flatMap(tool => GENERATORS[tool](checker, true).map(file => file.path)), DEVIN_HOOKS, REPO_LAUNCHER])];
}

/** One agent's project files, Windsurf's at the path Devin Desktop reads here (windsurf-hooks.ts). */
export function projectFilesFor(cwd: string, tool: HookTool, checker: CheckerCommandSpec, opts: { block: boolean; dlp: boolean; brief: boolean }): GeneratedFile[] {
    const files = GENERATORS[tool](checker, opts.block, opts.dlp, opts.brief);
    if (tool !== 'windsurf' || windsurfHooksPath(cwd) !== DEVIN_HOOKS) return files;
    // Devin Desktop's format has no `version` key: the person's file gets only Rigour's hooks.
    return files.map(file => file.path !== WINDSURF_HOOKS ? file : { ...file, path: DEVIN_HOOKS, content: jsonText({ hooks: JSON.parse(file.content).hooks }) });
}
