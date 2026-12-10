/**
 * Where Codex sends its model calls, resolved as Codex 0.173 resolves it (its binary's own messages and defaults):
 * - the provider is `model_provider`, or the selected profile's (`profile = "x"` picks `[profiles.x]`);
 * - the built-in providers cannot be overridden by a `[model_providers.<id>]` table ("Built-in providers cannot be
 *   overridden"), so such a table changes nothing: `openai` is still OpenAI;
 * - the built-in `openai` provider takes OPENAI_BASE_URL;
 * - `ollama` and `lmstudio` (and `oss`) are this machine's own servers (ports 11434 and 1234);
 * - `amazon-bedrock` is the company's own AWS account, as Claude Code's Bedrock switch is;
 * - any other id is the `base_url` of its `[model_providers.<id>]` table.
 * Codex's top-level `openai_base_url` setting is not read: its effect could not be verified, so a Codex that relies on
 * it is treated as calling OpenAI (refused under offline), the reading that refuses.
 */
import { codexConfig } from './codex-model.js';

type Env = Record<string, string | undefined>;

export interface CodexEndpoint { url?: string; name?: string; local?: boolean; via: string }

const LOCAL_BUILT_INS: Record<string, string> = {
    oss: 'http://localhost:11434/v1',
    ollama: 'http://localhost:11434/v1',
    lmstudio: 'http://localhost:1234/v1',
};

/** The provider id Codex uses with `codexHome`'s config: the selected profile's, else the top level's, else openai. */
function providerId(config: Map<string, string>): { id: string; via: string } {
    const profile = config.get('profile');
    const fromProfile = profile ? config.get(`profiles.${profile}.model_provider`) : undefined;
    if (fromProfile) return { id: fromProfile, via: `profiles.${profile}.model_provider` };
    const top = config.get('model_provider');
    return top ? { id: top, via: 'model_provider' } : { id: 'openai', via: 'Codex default' };
}

/** Where Codex with `codexHome` sends its calls: a URL, a cloud account's name, or OpenAI's own (no url). */
export function codexEndpoint(codexHome: string, env: Env): CodexEndpoint {
    const config = codexConfig(codexHome);
    const { id, via } = providerId(config);
    if (id === 'openai') {
        const base = env.OPENAI_BASE_URL?.trim();
        return base ? { url: base, via: `OPENAI_BASE_URL (${via} openai)` } : { via: `${via} openai` };
    }
    if (LOCAL_BUILT_INS[id]) {
        const override = id === 'lmstudio' ? undefined : env.CODEX_OSS_BASE_URL?.trim();
        return override ? { url: override, via: `CODEX_OSS_BASE_URL (${via} ${id})` } : { url: LOCAL_BUILT_INS[id], local: true, via: `${via} ${id}` };
    }
    if (id === 'amazon-bedrock') return { name: 'Amazon Bedrock', via: `${via} amazon-bedrock` };
    const base = config.get(`model_providers.${id}.base_url`);
    return base ? { url: base, via: `${via} ${id}, model_providers.${id}.base_url` } : { via: `${via} ${id} (no base_url)` };
}
