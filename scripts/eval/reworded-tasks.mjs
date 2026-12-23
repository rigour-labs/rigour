#!/usr/bin/env node
/**
 * Whether a briefing points at existing code when the task says it in other words. A small codebase is written to a
 * temporary folder (reworded-tasks.json, and the functions of pattern-intent.json among them), indexed, and asked
 * each set's tasks. Listed: tasks with a right answer whose list holds it. Noise: unrelated tasks that got a list.
 * By words always; by meaning too where the on-device model is installed.
 *
 *   pnpm build && node scripts/eval/reworded-tasks.mjs [--misses]
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
const core = path.join(here, '../../packages/rigour-core/dist');
const { existingCodeForGoal, goalMeaning } = await import(`${core}/brief/existing-code.js`);
const { getDefaultIndexPath, PatternIndexer, savePatternIndex } = await import(`${core}/pattern-index/indexer.js`);
const read = name => JSON.parse(fs.readFileSync(path.join(here, name), 'utf8'));

const reworded = read('reworded-tasks.json');
const intents = read('pattern-intent.json');
const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'reworded-tasks-'));
try {
    const code = { ...reworded.code, ...Object.fromEntries(intents.patterns.map(p => [`src/shared/${p.name}.ts`, [p.name]])) };
    for (const [file, functions] of Object.entries(code)) {
        fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
        fs.writeFileSync(path.join(repo, file), functions.map(f => {
            const [name, said] = f.split(': ');
            return `${said ? `/** ${said} */\n` : ''}export function ${name}() {}\n`;
        }).join('\n'));
    }
    const modes = ['words', 'meaning'];
    console.log('set       by       listed       noise');
    for (const mode of modes) {
        const index = await new PatternIndexer(repo, { useEmbeddings: mode === 'meaning' }).buildIndex();
        if (mode === 'meaning' && !index.patterns.some(p => p.embedding?.length)) {
            console.log('by meaning: not run, the on-device model is not installed (rigour setup --semantic)');
            continue;
        }
        await savePatternIndex(index, getDefaultIndexPath(repo));
        for (const [name, tasks] of [['reworded', reworded.tasks], ['intents', intents.queries]]) {
            let wanted = 0, listed = 0, unrelated = 0, noisy = 0;
            for (const { q, expect } of tasks) {
                const meaning = mode === 'meaning' ? await goalMeaning(repo, q) : undefined;
                const text = existingCodeForGoal(repo, q, { meaning }).map(item => item.text).join('\n');
                const right = expect.some(e => new RegExp(`\\b${e}\\b`).test(text));
                if (expect.length) { wanted++; if (right) listed++; } else { unrelated++; if (text) noisy++; }
                if (process.argv.includes('--misses') && (expect.length ? !right : text)) console.log(`  ${expect.length ? 'missed' : 'noise'}: ${q}${expect.length ? ` (${expect.join(', ')})` : ''}`);
            }
            console.log(`${name.padEnd(9)} ${mode.padEnd(8)} ${`${listed} of ${wanted}`.padEnd(12)} ${noisy} of ${unrelated}`);
        }
    }
} finally {
    fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
