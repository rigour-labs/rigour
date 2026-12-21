/**
 * Files `rigour demo --repo` writes into a clone of a real repository, each with a mistake agents make, so that
 * `rigour review` has a change to review there. Each is one the review reports as a thing to fix in that language
 * (demo.test.ts proves it on a stand-in repository); what it reports on the clone is still its own, and the demo says
 * so where it flags nothing in a file.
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
        description: 'imports two packages that do not exist, and a helper file it never wrote',
        code: [
            'import { magicParser } from \'ai-data-magic\';',
            'import { ultraCache } from \'quantum-cache-pro\';',
            'import { normalizeRecord } from \'./text-helpers\';',
            '',
            'export function loadData(raw: string) {',
            '    return ultraCache(magicParser(normalizeRecord(JSON.parse(raw))));',
            '}',
        ].join('\n'),
    },
];

/** For a Python repository. */
export const PYTHON_INJECTIONS: DriftInjection[] = [
    {
        filename: 'src/data_loader.py',
        description: 'imports two packages that do not exist, and a helper module it never wrote',
        code: [
            'import json',
            '',
            'from ai_data_magic import magic_parser',
            'from quantum_cache_pro import ultra_cache',
            '',
            'from .text_helpers import normalize_record',
            '',
            '',
            'def load_data(raw: str):',
            '    return ultra_cache(magic_parser(normalize_record(json.loads(raw))))',
        ].join('\n'),
    },
];
