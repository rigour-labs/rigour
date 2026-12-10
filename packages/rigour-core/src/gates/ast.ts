import fs from 'fs-extra';
import path from 'path';
import { walkFiles } from '../utils/scanner.js';
import { Gate, GateContext } from './base.js';
import { Failure, Gates } from '../types/index.js';
import { ASTHandler } from './ast-handlers/base.js';
import { TypeScriptHandler } from './ast-handlers/typescript.js';
import { PythonHandler } from './ast-handlers/python.js';
import { UniversalASTHandler } from './ast-handlers/universal.js';
import { directoriesAsGlobs, withDirectoryForms } from '../utils/glob-paths.js';

export class ASTGate extends Gate {
    private handlers: ASTHandler[] = [];

    constructor(private config: Gates) {
        super('ast-analysis', 'AST Structural Analysis');
        this.handlers.push(new TypeScriptHandler(config));
        this.handlers.push(new PythonHandler(config));
        this.handlers.push(new UniversalASTHandler(config));
    }

    async run(context: GateContext): Promise<Failure[]> {
        const failures: Failure[] = [];

        const patterns = (context.patterns || ['**/*.{ts,js,tsx,jsx,py,go,rs,cs,java,rb,c,cpp,php,swift,kt}']).map(p => p.replace(/\\/g, '/'));
        const defaultIgnore = [
            '**/node_modules/**',
            '**/dist/**',
            '**/build/**',
            '**/studio-dist/**',
            '**/.next/**',
            '**/coverage/**',
            '**/out/**',
            '**/target/**',
            '**/examples/**',
            '**/*.test.*',
            '**/*.spec.*',
            '**/__pycache__/**',
        ];
        const ignore = [...new Set([...(context.ignore || []), ...defaultIgnore])].map(p => p.replace(/\\/g, '/'));
        const normalizedCwd = context.cwd.replace(/\\/g, '/');

        // Find all supported files
        // Never into a linked folder (utils/scanner.ts walkFiles).
        const files = await walkFiles(directoriesAsGlobs(normalizedCwd, patterns), {
            cwd: normalizedCwd,
            ignore: withDirectoryForms(ignore),
            expandDirectories: false,
        });

        // Process files concurrently in batches for performance
        const CONCURRENCY = 16;
        for (let i = 0; i < files.length; i += CONCURRENCY) {
            const batch = files.slice(i, i + CONCURRENCY);
            const results = await Promise.allSettled(batch.map(async (file) => {
                const handler = this.handlers.find(h => h.supports(file));
                if (!handler) return [];

                const fullPath = path.join(context.cwd, file);
                const content = await fs.readFile(fullPath, 'utf-8');
                return handler.run({
                    cwd: context.cwd,
                    file: file,
                    content
                });
            }));
            for (const result of results) {
                if (result.status === 'fulfilled' && result.value.length > 0) {
                    failures.push(...result.value);
                }
            }
        }

        return failures;
    }
}
