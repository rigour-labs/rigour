/**
 * Where Rigour downloads from Hugging Face: the local model files, the model version check and the embedding model.
 * `HF_ENDPOINT` (the variable Hugging Face's own tools read) points them at a mirror, such as a company's
 * `https://hf-mirror.internal`. A value that is not an http or https URL is warned about once and the default is used.
 */
import { Logger } from './logger.js';
import { isOffline, offlineRefusal } from './offline.js';

export const HF_DEFAULT = 'https://huggingface.co';

type Env = Record<string, string | undefined>;

export interface HfEndpoint {
    /** The host to download from, without a trailing slash. */
    base: string;
    /** Whether HF_ENDPOINT set it (a valid value): an address the team chose. */
    configured: boolean;
    /** Why HF_ENDPOINT was ignored, when it was set to something that is not an http or https URL. */
    invalid?: string;
}

/** The Hugging Face host for `env`, read each time (a test or a profile may change it). */
export function hfEndpoint(env: Env = process.env): HfEndpoint {
    const raw = env.HF_ENDPOINT?.trim();
    if (!raw) return { base: HF_DEFAULT, configured: false };
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        return { base: HF_DEFAULT, configured: false, invalid: `HF_ENDPOINT is not a URL; using ${HF_DEFAULT}` };
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
        return { base: HF_DEFAULT, configured: false, invalid: `HF_ENDPOINT must be an http or https URL; using ${HF_DEFAULT}` };
    }
    return { base: raw.replace(/\/+$/, ''), configured: true };
}

let warned = false;

/** The host to download from, with a one-time warning when HF_ENDPOINT was set to something unusable. */
function hfBase(env: Env = process.env): string {
    const endpoint = hfEndpoint(env);
    if (endpoint.invalid && !warned) {
        warned = true;
        Logger.warn(endpoint.invalid);
    }
    return endpoint.base;
}

/**
 * Points Transformers.js (its `env` object) at the Hugging Face host: `remoteHost`, which the library joins with
 * `{model}/resolve/{revision}/`, so it ends in a slash. Its cache is still read first.
 */
export function applyHfEndpoint(library: { remoteHost: string }, env: Env = process.env): void {
    library.remoteHost = `${hfBase(env)}/`;
}

/**
 * What a run without embeddings says once (pattern-index/embeddings.ts): offline with no mirror, the address and the
 * fix are named, since the model could not be fetched.
 */
export function semanticDegradedNote(env: Env = process.env): string {
    const why = isOffline(env) && !hfEndpoint(env).configured
        ? ` (${offlineRefusal('huggingface.co for the embedding model', 'set HF_ENDPOINT to a mirror, or run once online to cache it')})` : '';
    return `Semantic enrichment is degraded${why}; structural and text retrieval remain available.`;
}

/** A file on the Hugging Face host: `repo` and `file` joined under `/resolve/main/`. */
export function hfFileUrl(repo: string, file: string, env: Env = process.env): string {
    return `${hfBase(env)}/${repo}/resolve/main/${file}`;
}
