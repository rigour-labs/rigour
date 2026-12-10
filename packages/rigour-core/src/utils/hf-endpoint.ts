/**
 * Where Rigour downloads from Hugging Face: the local model files, the model version check and the embedding model.
 * `HF_ENDPOINT` (the variable Hugging Face's own tools read) points them at a mirror, such as a company's
 * `https://hf-mirror.internal`. Downloads are https only (http-download.ts), so a value that is not an https URL is
 * warned about once and the default is used; under RIGOUR_OFFLINE=1 it counts as not set, and the refusal says why.
 * Only the mirror's origin and path are used: a user, a password, a query or a fragment in the value is dropped, so
 * nothing secret is in a URL Rigour prints or stores.
 */
import { Logger } from './logger.js';
import { isOffline, offlineRefusal } from './offline.js';
import { withoutTrailingSlashes } from './url-display.js';

export const HF_DEFAULT = 'https://huggingface.co';

type Env = Record<string, string | undefined>;

export interface HfEndpoint {
    /** The host and path to download from, without a trailing slash, a user, a password, a query or a fragment. */
    base: string;
    /** Whether HF_ENDPOINT set it (a valid value): an address the team chose. */
    configured: boolean;
    /** Why HF_ENDPOINT was ignored, when it was set to something that is not an https URL. */
    invalid?: string;
    /** What of HF_ENDPOINT was dropped (credentials, a query), when anything was. */
    dropped?: string;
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
    if (url.protocol !== 'https:') {
        return { base: HF_DEFAULT, configured: false, invalid: `HF_ENDPOINT must be an https URL (downloads are https only); using ${HF_DEFAULT}` };
    }
    const dropped = [url.username || url.password ? 'a user and password' : '', url.search ? 'a query' : '', url.hash ? 'a fragment' : ''].filter(Boolean);
    return { base: withoutTrailingSlashes(`${url.origin}${url.pathname}`), configured: true, ...(dropped.length ? { dropped: `HF_ENDPOINT's ${dropped.join(', ')} ${dropped.length === 1 ? 'is' : 'are'} not used` } : {}) };
}

const warned = new Set<string>();

/** The host to download from, with a warning, once each, when HF_ENDPOINT was unusable or had parts dropped. */
function hfBase(env: Env = process.env): string {
    const endpoint = hfEndpoint(env);
    const note = endpoint.invalid ?? endpoint.dropped;
    if (note && !warned.has(note)) {
        warned.add(note);
        Logger.warn(note);
    }
    return endpoint.base;
}

/** What allows a Hugging Face download under RIGOUR_OFFLINE=1, with why HF_ENDPOINT was ignored when it was. */
export function hfOfflineAllow(env: Env = process.env): string {
    const invalid = hfEndpoint(env).invalid;
    return `set HF_ENDPOINT to an https mirror${invalid ? ` (${invalid.replace(/; using .*$/, '')})` : ''}`;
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
        ? ` (${offlineRefusal('huggingface.co for the embedding model', `${hfOfflineAllow(env)}, or run once online to cache it`)})` : '';
    return `Semantic enrichment is degraded${why}; structural and text retrieval remain available.`;
}

/** A file on the Hugging Face host: `repo` and `file` joined under `/resolve/main/`. */
export function hfFileUrl(repo: string, file: string, env: Env = process.env): string {
    return `${hfBase(env)}/${repo}/resolve/main/${file}`;
}
