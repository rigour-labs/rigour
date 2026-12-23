/**
 * What Studio's Memory page lists as remembered facts: the notes agents saved, read from the files the MCP server writes
 * (core memory/store.ts). The repository's are one store for all its worktrees, so they are listed once wherever Studio
 * was opened.
 */
import { memoryFile } from '@rigour-labs/core';
import { readJsonFile } from './studio-files.js';

type Entry = Record<string, unknown>;

export function studioMemory(cwd: string): { memories: Record<string, Entry>; sources: string[] } {
    const sources: string[] = [];
    const memories: Record<string, Entry> = {};
    for (const [label, file] of [['project', memoryFile(cwd, 'repo')], ['global', memoryFile(cwd, 'user')]]) {
        const data = readJsonFile<Entry>(file);
        if (!data) continue;
        sources.push(label);
        const entries = data.memories && typeof data.memories === 'object' ? data.memories : data;
        for (const [key, value] of Object.entries(entries)) {
            const namespaced = memories[key] ? `${label}:${key}` : key;
            memories[namespaced] = { ...(typeof value === 'object' && value !== null ? value : { value }), source: label };
        }
    }
    return { memories, sources };
}
