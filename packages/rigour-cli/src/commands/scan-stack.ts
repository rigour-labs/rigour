/**
 * The stack `rigour scan` detects in a repository: its languages, and whether it has Docker, Terraform or SQL files.
 */
import { repositoryFiles } from '@rigour-labs/core';

export interface StackSignals {
    languages: string[];
    hasDocker: boolean;
    hasTerraform: boolean;
    hasSql: boolean;
}

const LANGUAGE_PATTERNS: Record<string, string[]> = {
    'TypeScript': ['**/*.ts', '**/*.tsx'],
    'JavaScript': ['**/*.js', '**/*.jsx', '**/*.mjs', '**/*.cjs'],
    'Python': ['**/*.py'],
    'Go': ['**/*.go'],
    'Java': ['**/*.java'],
    'Kotlin': ['**/*.kt'],
    'C#': ['**/*.cs'],
    'Ruby': ['**/*.rb', '**/*.rake'],
    'Rust': ['**/*.rs'],
};

const COMMON_IGNORE = [
    '**/node_modules/**',
    '**/.git/**',
    '**/dist/**',
    '**/build/**',
    '**/.next/**',
    '**/coverage/**',
    '**/vendor/**',
    '**/.venv/**',
    '**/venv/**',
    '**/target/**',
    '**/.terraform/**',
    '**/*.min.js',
];

export async function detectStackSignals(cwd: string): Promise<StackSignals> {
    // The repository's files, its .gitignore respected; a linked folder (a workspace link, a loop back up the tree) is
    // never walked, so its files are not listed again.
    const any = async (patterns: string[]) => (await repositoryFiles(cwd, patterns, COMMON_IGNORE)).length > 0;
    const found = await Promise.all(Object.entries(LANGUAGE_PATTERNS).map(async ([language, patterns]) => (await any(patterns) ? language : undefined)));
    const [hasDocker, hasTerraform, hasSql] = await Promise.all([
        any(['**/Dockerfile', '**/docker-compose*.yml', '**/*.dockerfile']),
        any(['**/*.tf', '**/*.tfvars', '**/*.hcl']),
        any(['**/*.sql']),
    ]);

    return {
        languages: found.filter((language): language is string => !!language),
        hasDocker,
        hasTerraform,
        hasSql,
    };
}
