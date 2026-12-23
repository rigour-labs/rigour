/**
 * Configuration & Utility Helpers
 *
 * Shared utilities for config loading, memory persistence,
 * Studio event logging, and diff parsing.
 *
 * @since v2.17.0 — extracted from monolithic index.ts
 */
import fs from "fs-extra";
import path from "path";
import yaml from "yaml";
import { randomUUID } from "crypto";
import { ConfigSchema, localStatePath, memoryFile, readMemoryStore, userMemoryEnabled, type MemoryStore } from "@rigour-labs/core";
import { assertOwnRepository } from '@rigour-labs/core/profile';

// ─── Config Loading ───────────────────────────────────────────────
/**
 * The repository's rigour.yml, or Rigour's defaults when it has none. A tool
 * call never writes into the user's repository to create one (`rigour setup --team`
 * writes one), so the first call in a new repository behaves like `rigour review`.
 */
export async function loadConfig(cwd: string) {
    const configPath = path.join(cwd, "rigour.yml");
    if (!(await fs.pathExists(configPath))) {
        noteMissingConfig(cwd);
        return ConfigSchema.parse({});
    }
    const configContent = await fs.readFile(configPath, "utf-8");
    return ConfigSchema.parse(yaml.parse(configContent));
}

const notedMissingConfig = new Set<string>();

function noteMissingConfig(cwd: string): void {
    if (notedMissingConfig.has(cwd)) return;
    notedMissingConfig.add(cwd);
    console.error(`[RIGOUR] No rigour.yml in ${cwd}; using defaults. To set up hooks run \`npx @rigour-labs/cli setup\`; \`npx @rigour-labs/cli setup --team\` also writes a rigour.yml to tune the checks.`);
}

// ─── Memory Persistence ───────────────────────────────────────────
// Where notes live and how they are read is core's (memory/store.ts), so the briefing reads what is saved here.
export { userMemoryEnabled, type MemoryStore };

export const USER_MEMORY_OFF = 'User memory is off on this server (RIGOUR_USER_MEMORY=off); use scope "repo".';

/** The repository a call works in: the call's own cwd, else RIGOUR_CWD, else where the server was started. */
export function resolveCwd(args: unknown): string {
    const given = (args as { cwd?: unknown } | undefined)?.cwd;
    return typeof given === 'string' && given ? given : process.env.RIGOUR_CWD || process.cwd();
}

/** Where memories live: `repo` in this checkout's local state (in its git directory), `user` in ~/.rigour/ for all. */
export type LocalMemoryScope = 'repo' | 'user';

export async function getMemoryPath(cwd: string, scope: LocalMemoryScope = 'repo'): Promise<string> {
    const file = memoryFile(cwd, scope);
    await fs.ensureDir(path.dirname(file));
    return file;
}

export async function loadMemory(cwd: string, scope: LocalMemoryScope = 'repo'): Promise<MemoryStore> {
    return readMemoryStore(cwd, scope);
}

export async function saveMemory(cwd: string, store: MemoryStore, scope: LocalMemoryScope = 'repo'): Promise<void> {
    if (scope === 'user' && !userMemoryEnabled()) throw new Error(USER_MEMORY_OFF);
    const memPath = await getMemoryPath(cwd, scope);
    await fs.writeFile(memPath, JSON.stringify(store, null, 2));
}

// ─── MCP Settings ────────────────────────────────────────────────
export interface McpSettings {
    deep_default_mode: 'off' | 'quick' | 'full';
}

const DEFAULT_MCP_SETTINGS: McpSettings = {
    deep_default_mode: 'off',
};

export async function getMcpSettingsPath(cwd: string): Promise<string> {
    const file = localStatePath(cwd, "mcp-settings.json");
    await fs.ensureDir(path.dirname(file));
    return file;
}

export async function loadMcpSettings(cwd: string): Promise<McpSettings> {
    const settingsPath = await getMcpSettingsPath(cwd);
    if (!(await fs.pathExists(settingsPath))) {
        return DEFAULT_MCP_SETTINGS;
    }

    try {
        const raw = await fs.readJson(settingsPath);
        const deepMode = raw?.deep_default_mode;
        if (deepMode === 'quick' || deepMode === 'full' || deepMode === 'off') {
            return { deep_default_mode: deepMode };
        }
    } catch {
        // Fall through to defaults.
    }

    return DEFAULT_MCP_SETTINGS;
}

export async function saveMcpSettings(cwd: string, settings: McpSettings): Promise<void> {
    const settingsPath = await getMcpSettingsPath(cwd);
    await fs.writeJson(settingsPath, settings, { spaces: 2 });
}

// ─── Studio Event Logging ─────────────────────────────────────────
export async function logStudioEvent(cwd: string, event: any): Promise<boolean> {
    if (!assertOwnRepository(cwd)) return false;
    try {
        const eventsPath = localStatePath(cwd, "events.jsonl");
        await fs.ensureDir(path.dirname(eventsPath));
        const logEntry =
            JSON.stringify({
                id: randomUUID(),
                timestamp: new Date().toISOString(),
                ...event,
            }) + "\n";
        await fs.appendFile(eventsPath, logEntry);
        return true;
    } catch {
        return false;
    }
}
