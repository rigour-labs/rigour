import { describe, expect, it, vi } from 'vitest';
import { applyHfEndpoint, hfBase, hfEndpoint, hfFileUrl } from './hf-endpoint.js';
import { Logger } from './logger.js';
import { buildModelInfo, versionCheckUrl } from '../inference/types.js';

const MIRROR = { HF_ENDPOINT: 'https://hf-mirror.internal' };

describe('the Hugging Face host', () => {
    it('is huggingface.co without HF_ENDPOINT, and the mirror with it, a trailing slash or not', () => {
        expect(hfEndpoint({})).toEqual({ base: 'https://huggingface.co', configured: false });
        expect(hfEndpoint(MIRROR)).toEqual({ base: 'https://hf-mirror.internal', configured: true });
        expect(hfEndpoint({ HF_ENDPOINT: 'https://hf-mirror.internal/hub//' })).toEqual({ base: 'https://hf-mirror.internal/hub', configured: true });
        expect(hfFileUrl('Qwen/Model-GGUF', 'model.gguf', { HF_ENDPOINT: 'http://hf-mirror.internal:8080/' })).toBe('http://hf-mirror.internal:8080/Qwen/Model-GGUF/resolve/main/model.gguf');
    });

    it('ignores a value that is not an http or https URL, says so once, and never throws', () => {
        expect(hfEndpoint({ HF_ENDPOINT: 'hf-mirror.internal' })).toMatchObject({ base: 'https://huggingface.co', configured: false, invalid: expect.stringContaining('not a URL') });
        expect(hfEndpoint({ HF_ENDPOINT: 'ftp://hf-mirror.internal' })).toMatchObject({ base: 'https://huggingface.co', invalid: expect.stringContaining('http or https') });
        const warn = vi.spyOn(Logger, 'warn').mockImplementation(() => {});
        try {
            expect(hfBase({ HF_ENDPOINT: 'file:///models' })).toBe('https://huggingface.co');
            expect(hfBase({ HF_ENDPOINT: 'file:///models' })).toBe('https://huggingface.co');
            expect(warn).toHaveBeenCalledTimes(1);
        } finally {
            warn.mockRestore();
        }
    });

    it('builds the model files and the version check from it', () => {
        expect(buildModelInfo('lite', '6.0.0', MIRROR).url).toBe('https://hf-mirror.internal/rigour-labs/rigour-lite-v6.0.0-gguf/resolve/main/rigour-lite-v6.0.0-q4_k_m.gguf');
        expect(buildModelInfo('lite', '6.0.0', {}).url).toBe('https://huggingface.co/rigour-labs/rigour-lite-v6.0.0-gguf/resolve/main/rigour-lite-v6.0.0-q4_k_m.gguf');
        expect(versionCheckUrl(MIRROR)).toBe('https://hf-mirror.internal/datasets/rigour-labs/rigour-rlaif-data/resolve/main/latest_version.json');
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
