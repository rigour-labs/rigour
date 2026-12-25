/** Keep the previous public API usable for callers checking for built-in models. */
import path from 'path';
import { RIGOUR_DIR } from '../storage/db.js';
import type { ModelTier, ModelInfo } from './types.js';

export const MODEL_REQUIRED = 'No built-in model. Supply --provider local --model-path <file.gguf> or configure a provider for deep analysis.';

export interface CachedModel {
    path: string;
    info: ModelInfo;
    fallback: boolean;
}

export function getModelsDir(): string {
    return path.join(RIGOUR_DIR, 'models');
}

/** @deprecated Old caches are never selected automatically. */
export async function getCachedModel(_tier: ModelTier): Promise<CachedModel | null> {
    return null;
}

export async function isModelCached(_tier: ModelTier): Promise<boolean> {
    return false;
}

/** @deprecated There is no implicit model to describe or download. */
export function getModelInfo(_tier: ModelTier): never {
    throw new Error(MODEL_REQUIRED);
}

export const getModelPath = getModelInfo;

export async function ensureModel(_tier: ModelTier, _progress?: (message: string, percent?: number) => void): Promise<never> {
    throw new Error(MODEL_REQUIRED);
}

export const downloadModel = ensureModel;
