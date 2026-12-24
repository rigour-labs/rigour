/** Where each agent keeps its settings on this machine, and which of them are installed here. */
import fs from 'fs';
import os from 'os';
import path from 'path';

/**
 * Where the agents keep their user-level configs: RIGOUR_AGENT_HOME when set (tests, a sandbox),
 * else the OS home. Read from the environment Rigour sees, not os.homedir() alone, which ignores a
 * changed HOME inside worker threads: every write to an agent's home goes through this.
 */
export function agentHome(): string {
    return process.env.RIGOUR_AGENT_HOME || os.homedir();
}

/** Codex's own folder: CODEX_HOME where the person moved it, but never outside a sandbox's agent home. */
export function codexHome(): string {
    const moved = process.env.CODEX_HOME?.trim();
    return moved && !process.env.RIGOUR_AGENT_HOME ? path.resolve(moved) : path.join(agentHome(), '.codex');
}

/** A user-level file by the name setup and uninstall give it (`.codex/hooks.json`), where it is on this machine. */
export function userFile(rel: string): string {
    const inCodex = /^\.codex[\\/](.+)$/.exec(rel)?.[1];
    return inCodex ? path.join(codexHome(), inCodex) : path.join(agentHome(), rel);
}

/** Where each agent keeps its settings at user level: an agent with no such folder is not installed here. */
const AGENT_FOLDER = { claude: '.claude', cursor: '.cursor', windsurf: '.codeium/windsurf', cline: 'Documents/Cline' } as const;

/** The agents installed on this machine, Claude Code when none is: the only ones whose user-level config Rigour writes. */
export function installedAgents(): Array<keyof typeof AGENT_FOLDER | 'codex'> {
    const found: Array<keyof typeof AGENT_FOLDER | 'codex'> = (Object.keys(AGENT_FOLDER) as Array<keyof typeof AGENT_FOLDER>).filter(agent => fs.existsSync(path.join(agentHome(), AGENT_FOLDER[agent])));
    if (fs.existsSync(codexHome())) found.push('codex');
    return found.length ? found : ['claude'];
}
