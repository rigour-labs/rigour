import { describe, expect, it } from 'vitest';
import { ensureModel, downloadModel, getCachedModel, getModelInfo, isModelCached } from './model-manager.js';
import { SidecarProvider } from './sidecar-provider.js';

describe('no implicit local model', () => {
    it.each(['lite', 'deep', 'legacy', 'max'] as const)('does not look up or download a %s model', async tier => {
        expect(await isModelCached(tier)).toBe(false);
        expect(await getCachedModel(tier)).toBeNull();
        expect(() => getModelInfo(tier)).toThrow('--model-path');
        await expect(ensureModel(tier)).rejects.toThrow('--model-path');
        await expect(downloadModel(tier)).rejects.toThrow('--model-path');
        const sidecar = new SidecarProvider(tier);
        expect(await sidecar.isAvailable()).toBe(false);
        await expect(sidecar.setup()).rejects.toThrow('--model-path');
        expect(sidecar.getActiveModel()).toBeNull();
    });
});
