/**
 * Files `rigour demo --repo` writes into a clone of a real repository, each with a mistake agents make, so that
 * `rigour review` has a change to review there. What the review then reports is its own; nothing here says what it finds.
 */

export interface DriftInjection {
    filename: string;
    description: string;
    code: string;
}

/** For a TypeScript or JavaScript repository. */
export const TS_INJECTIONS: DriftInjection[] = [
    {
        filename: 'src/ai-data-loader.ts',
        description: 'imports packages that do not exist',
        code: [
            'import { z } from \'zod\';',
            'import { magicParser } from \'ai-data-magic\';',
            'import { ultraCache } from \'quantum-cache-pro\';',
            '',
            'const schema = z.object({ name: z.string(), email: z.string().email() });',
            '',
            'export function loadData(raw: unknown) {',
            '    return ultraCache(magicParser(schema.parse(raw)));',
            '}',
        ].join('\n'),
    },
    {
        filename: 'src/api-handler.ts',
        description: 'calls an async function without awaiting it',
        code: [
            'export async function fetchUser(id: string) {',
            '    const res = await fetch(`/api/users/${id}`);',
            '    return res.json();',
            '}',
            '',
            'export function handleRequest(req: any, res: any) {',
            '    fetchUser(req.params.id);',
            '    res.send(\'Processing...\');',
            '}',
        ].join('\n'),
    },
];

/** For a Python repository. */
export const PYTHON_INJECTIONS: DriftInjection[] = [
    {
        filename: 'src/middleware/cors_config.py',
        description: 'allows every origin with credentials',
        code: [
            'from fastapi.middleware.cors import CORSMiddleware',
            '',
            'def setup_cors(app):',
            '    app.add_middleware(',
            '        CORSMiddleware,',
            '        allow_origins=["*"],',
            '        allow_credentials=True,',
            '        allow_methods=["*"],',
            '        allow_headers=["*"],',
            '    )',
        ].join('\n'),
    },
    {
        filename: 'src/config.py',
        description: 'writes secrets into source',
        code: [
            'class Config:',
            '    SECRET_KEY = "super-secret-key-12345"',
            '    DATABASE_URL = "postgresql://admin:p@ssw0rd@prod-db:5432/app"',
            '    DEBUG = True',
        ].join('\n'),
    },
];
