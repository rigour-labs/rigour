/**
 * Inference provider interface for Rigour deep analysis.
 * Supports sidecar binary (local llama.cpp), cloud APIs (Claude/OpenAI).
 */
import type { Severity } from '../types/index.js';

/**
 * Abstract inference provider — all backends implement this.
 */
export interface InferenceProvider {
    /** Provider name for logging/reporting */
    readonly name: string;

    /** Check if this provider is available (binary exists, API key valid, etc.) */
    isAvailable(): Promise<boolean>;

    /**
     * One-time setup: download model, verify binary, etc.
     * Should show progress to user via callback.
     */
    setup(onProgress?: (message: string) => void): Promise<void>;

    /**
     * Run inference on a prompt. Returns raw text response.
     * Provider handles tokenization, temperature, etc.
     */
    analyze(prompt: string, options?: InferenceOptions): Promise<string>;

    /**
     * Multi-turn conversation with tools the model may call (cloud providers).
     * The caller runs the tools and sends their results back as `tool` messages.
     */
    chat?(messages: ChatMessage[], tools: ChatTool[], options?: InferenceOptions): Promise<ChatReply>;

    /** Tokens (and cost, when known) used since setup; cloud providers only. */
    usage?(): InferenceUsage;

    /** Clean up resources (kill process, close connection) */
    dispose(): void;
}

export interface ChatTool {
    name: string;
    description: string;
    /** JSON schema of the tool's arguments. */
    parameters: Record<string, unknown>;
}

export interface ToolCall {
    id: string;
    name: string;
    arguments: Record<string, unknown>;
}

export type ChatMessage =
    | { role: 'user'; content: string }
    | { role: 'assistant'; content: string; toolCalls?: ToolCall[] }
    | { role: 'tool'; toolCallId: string; content: string };

export interface ChatReply {
    text: string;
    toolCalls: ToolCall[];
}

export interface InferenceUsage {
    inputTokens: number;
    outputTokens: number;
    /** Provider-reported or priced cost in USD; undefined when the model is not priced. */
    costUsd?: number;
}

export interface InferenceOptions {
    maxTokens?: number;
    temperature?: number;
    timeout?: number;
    jsonMode?: boolean;
    /** Constrain local output to this JSON schema instead of the findings schema. */
    jsonSchema?: Record<string, unknown>;
    /** chat(): 'none' forbids tool calls while keeping the tools defined (a history with tool calls needs them). */
    toolChoice?: 'auto' | 'none';
}

/**
 * A single finding from deep LLM analysis.
 */
export interface DeepFinding {
    /** Category like 'srp_violation', 'god_function', 'dry_violation' */
    category: string;
    /** Severity level */
    severity: Severity;
    /** Relative file path */
    file: string;
    /** Line number (if available) */
    line?: number;
    /** Human-readable description of the issue */
    description: string;
    /** Actionable suggestion for how to fix */
    suggestion: string;
    /** LLM confidence score 0.0-1.0 */
    confidence: number;
    /** The titles of Rigour's checks that also flag this line, for a different problem (deep/pr-review.ts). */
    alsoAt?: string;
}

/**
 * Result of a deep analysis batch.
 */
export interface DeepAnalysisResult {
    findings: DeepFinding[];
    model: string;
    tokensUsed?: number;
    durationMs: number;
}

/** Local analysis profiles. A profile never selects model weights. */
export type ModelTier = 'deep' | 'lite' | 'legacy' | 'max';

/** The local tier for a run: --max, then --pro, then the lite default. */
export function localTier(options: { max?: boolean; pro?: boolean }): ModelTier {
    return options.max ? 'max' : options.pro ? 'deep' : 'lite';
}

/**
 * Model info for download/caching.
 */
export interface ModelInfo {
    tier: ModelTier;
    name: string;
    filename: string;
    url: string;
    sizeBytes: number;    // approximate size in bytes
    sizeHuman: string;    // e.g. "350MB"
}

/** @deprecated No built-in models. Supply a modelPath or configure a provider. */
export const MODELS: Readonly<Partial<Record<ModelTier, ModelInfo>>> = Object.freeze({});
