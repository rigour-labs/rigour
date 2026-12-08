/**
 * Where an import specifier points inside the repository: a relative path, or a tsconfig `paths` alias (`@/…`) from
 * the root tsconfig. A package, a file that is not there, or one outside the repository resolves to nothing.
 */
import path from 'path';
import ts from 'typescript';
import { fileText } from './file-cache.js';
import { pathKey } from './path-key.js';

const EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];

interface Alias { prefix: string; suffix: string; exact: boolean; targets: string[] }

export class Resolver {
    private readonly aliases: Alias[];
    private readonly resolved = new Map<string, string | null>();

    private readonly known?: Set<string>;

    /** @param known the repository's source files (absolute, in any form), when listed: a lookup instead of the file system. */
    constructor(private readonly cwd: string, known?: Set<string>) {
        this.aliases = aliasesOf(cwd);
        // Keyed one way: Node's paths, git's and TypeScript's differ in separators on Windows.
        this.known = known && new Set([...known].map(file => pathKey(file)));
    }

    resolve(from: string, specifier: string): string | undefined {
        const memo = `${path.dirname(from)}\u0000${specifier}`;
        if (!this.resolved.has(memo)) {
            const found = this.find(from, specifier);
            this.resolved.set(memo, found === undefined ? null : pathKey(found));
        }
        return this.resolved.get(memo) ?? undefined;
    }

    private find(from: string, specifier: string): string | undefined {
        const bases = specifier.startsWith('.') ? [path.resolve(path.dirname(from), specifier)] : this.aliased(specifier);
        for (const base of bases) {
            const found = candidates(base).find(candidate => this.exists(candidate));
            if (found) return found;
        }
        return undefined;
    }

    private aliased(specifier: string): string[] {
        return this.aliases.filter(alias => matches(alias, specifier))
            .flatMap(a => a.targets.map(target => target.replace('*', specifier.slice(a.prefix.length, specifier.length - a.suffix.length))));
    }

    private exists(file: string): boolean {
        const relative = path.relative(this.cwd, file);
        if (relative.startsWith('..') || path.isAbsolute(relative) || /(^|[\\/])node_modules[\\/]/.test(relative)) return false;
        return this.known ? this.known.has(pathKey(file)) : fileText(file) !== undefined;
    }
}

function matches(alias: Alias, specifier: string): boolean {
    if (alias.exact) return specifier === alias.prefix;
    return specifier.startsWith(alias.prefix) && specifier.endsWith(alias.suffix) && specifier.length >= alias.prefix.length + alias.suffix.length;
}

function candidates(base: string): string[] {
    const stem = base.replace(/\.(m|c)?jsx?$/, '');
    return [base, ...EXTENSIONS.map(ext => stem + ext), ...EXTENSIONS.map(ext => path.join(base, `index${ext}`))];
}

/** The root tsconfig's `paths`, each target made absolute against its `baseUrl`. */
function aliasesOf(cwd: string): Alias[] {
    const file = path.join(cwd, 'tsconfig.json');
    const text = fileText(file);
    const options = text ? ts.parseConfigFileTextToJson(file, text).config?.compilerOptions : undefined;
    const paths: Record<string, string[]> = options?.paths ?? {};
    const base = path.resolve(cwd, options?.baseUrl ?? '.');
    return Object.entries(paths).filter(([pattern]) => (pattern.match(/\*/g) ?? []).length <= 1).map(([pattern, targets]) => {
        const [prefix, suffix = ''] = pattern.split('*');
        return { prefix, suffix, exact: !pattern.includes('*'), targets: targets.map(target => path.resolve(base, target)) };
    }).filter(alias => alias.prefix.length > 0);
}
