import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyHfEndpoint, hfEndpoint, hfFileUrl, hfOfflineAllow, semanticDegradedNote } from './hf-endpoint.js';
import { Logger } from './logger.js';
import { buildModelInfo, versionCheckUrl } from '../inference/types.js';

const MIRROR = { HF_ENDPOINT: 'https://hf-mirror.internal' };

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('the Hugging Face host', () => {
    it('is huggingface.co without HF_ENDPOINT, and the mirror with it, a trailing slash or not', () => {
        expect(hfEndpoint({})).toEqual({ base: 'https://huggingface.co', configured: false });
        expect(hfEndpoint(MIRROR)).toEqual({ base: 'https://hf-mirror.internal', configured: true });
        expect(hfEndpoint({ HF_ENDPOINT: 'https://hf-mirror.internal/hub//' })).toEqual({ base: 'https://hf-mirror.internal/hub', configured: true });
        expect(hfFileUrl('Qwen/Model-GGUF', 'model.gguf', { HF_ENDPOINT: 'https://hf-mirror.internal:8443/' })).toBe('https://hf-mirror.internal:8443/Qwen/Model-GGUF/resolve/main/model.gguf');
    });

    it('uses only the origin and path: a user, a password, a query and a fragment are dropped, and said', () => {
        const endpoint = hfEndpoint({ HF_ENDPOINT: 'https://user:s3cret@hf-mirror.internal/hub/?token=abc#frag' });
        expect(endpoint).toEqual({ base: 'https://hf-mirror.internal/hub', configured: true, dropped: "HF_ENDPOINT's a user and password, a query, a fragment are not used" });
        expect(hfFileUrl('Qwen/Model-GGUF', 'model.gguf', { HF_ENDPOINT: 'https://hf-mirror.internal/?sig=x' })).toBe('https://hf-mirror.internal/Qwen/Model-GGUF/resolve/main/model.gguf');
    });

    it('accepts https only: http, as downloads are https only, is refused with a warning and the default is used', () => {
        expect(hfEndpoint({ HF_ENDPOINT: 'http://hf-mirror.internal' })).toMatchObject({ base: 'https://huggingface.co', configured: false, invalid: expect.stringContaining('must be an https URL') });
        expect(hfOfflineAllow({ HF_ENDPOINT: 'http://hf-mirror.internal' })).toBe('set HF_ENDPOINT to an https mirror (HF_ENDPOINT must be an https URL (downloads are https only))');
        expect(semanticDegradedNote({ RIGOUR_OFFLINE: '1', HF_ENDPOINT: 'http://hf-mirror.internal' })).toContain('not contacting huggingface.co');
    });

    it('ignores a value that is not an https URL, says so once, and never throws', () => {
        expect(hfEndpoint({ HF_ENDPOINT: 'hf-mirror.internal' })).toMatchObject({ base: 'https://huggingface.co', configured: false, invalid: expect.stringContaining('not a URL') });
        expect(hfEndpoint({ HF_ENDPOINT: 'ftp://hf-mirror.internal' })).toMatchObject({ base: 'https://huggingface.co', invalid: expect.stringContaining('https URL') });
        const warn = vi.spyOn(Logger, 'warn').mockImplementation(() => {});
        const invalid = { HF_ENDPOINT: 'file:///models' };
        expect(hfFileUrl('Qwen/Model-GGUF', 'model.gguf', invalid)).toBe('https://huggingface.co/Qwen/Model-GGUF/resolve/main/model.gguf');
        expect(hfFileUrl('Qwen/Model-GGUF', 'model.gguf', invalid)).toBe('https://huggingface.co/Qwen/Model-GGUF/resolve/main/model.gguf');
        expect(warn).toHaveBeenCalledTimes(1);
    });

    it('builds the model files and the version check from it', () => {
        vi.stubEnv('HF_ENDPOINT', 'https://hf-mirror.internal/');
        expect(buildModelInfo('lite', '6.0.0').url).toBe('https://hf-mirror.internal/rigour-labs/rigour-lite-v6.0.0-gguf/resolve/main/rigour-lite-v6.0.0-q4_k_m.gguf');
        expect(versionCheckUrl()).toBe('https://hf-mirror.internal/datasets/rigour-labs/rigour-rlaif-data/resolve/main/latest_version.json');
        vi.stubEnv('HF_ENDPOINT', '');
        expect(buildModelInfo('lite', '6.0.0').url).toBe('https://huggingface.co/rigour-labs/rigour-lite-v6.0.0-gguf/resolve/main/rigour-lite-v6.0.0-q4_k_m.gguf');
        expect(versionCheckUrl({})).toBe('https://huggingface.co/datasets/rigour-labs/rigour-rlaif-data/resolve/main/latest_version.json');
    });

    it("points the embedding library's remoteHost at it, ending in a slash as the library expects", () => {
        const library = { remoteHost: 'https://huggingface.co/' };
        applyHfEndpoint(library, { HF_ENDPOINT: 'https://hf-mirror.internal/' });
        expect(library.remoteHost).toBe('https://hf-mirror.internal/');
        applyHfEndpoint(library, {});
        expect(library.remoteHost).toBe('https://huggingface.co/');
    });
});

describe('the note when embeddings are unavailable', () => {
    it('names the offline refusal and its fix when offline without a mirror, and nothing more otherwise', () => {
        expect(semanticDegradedNote({ RIGOUR_OFFLINE: '1' })).toBe('Semantic enrichment is degraded (RIGOUR_OFFLINE=1: not contacting huggingface.co for the embedding model; set HF_ENDPOINT to an https mirror, or run once online to cache it); structural and text retrieval remain available.');
        expect(semanticDegradedNote({ RIGOUR_OFFLINE: '1', ...MIRROR })).toBe('Semantic enrichment is degraded; structural and text retrieval remain available.');
        expect(semanticDegradedNote({})).toBe('Semantic enrichment is degraded; structural and text retrieval remain available.');
    });
});
