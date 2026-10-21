/**
 * The files the row flow may read beside the one being judged: its relative imports, and the change's other files
 * where a function it follows is called. Each file is parsed once per run, and only on demand. A file outside the
 * repository is never read.
 */
import fs from 'fs';
import path from 'path';
import ts from 'typescript';

const EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];

export class Sources {
    private readonly parsed = new Map<string, ts.SourceFile | null>();
    private readonly texts = new Map<string, string | null>();

    /**
     * @param cwd the repository root; without it nothing beyond the judged file is read.
     * @param changed the change's files (relative to `cwd`): where call sites are looked for, with their direct imports.
     */
    constructor(private readonly cwd?: string, private readonly changed: string[] = []) {}

    /** The judged file, parsed from the content given (an edit may not be on disk yet). */
    home(file: string, content: string): ts.SourceFile {
        const name = this.cwd ? path.resolve(this.cwd, file) : file;
        const source = ts.createSourceFile(name, content, ts.ScriptTarget.Latest, true);
        this.parsed.set(name, source);
        this.texts.set(name, content);
        return source;
    }

    /** The file a relative import names, parsed; undefined for a package, a file that is not there, or one outside the repository. */
    imported(from: ts.SourceFile, specifier: string): ts.SourceFile | undefined {
        if (!this.cwd || !specifier.startsWith('.')) return undefined;
        const base = path.resolve(path.dirname(from.fileName), specifier);
        const stem = base.replace(/\.(m|c)?jsx?$/, '');
        const candidates = [base, ...EXTENSIONS.map(ext => stem + ext), ...EXTENSIONS.map(ext => path.join(base, `index${ext}`))];
        const found = candidates.find(candidate => this.inside(candidate) && this.text(candidate) !== undefined);
        return found ? this.parse(found) : undefined;
    }

    /** The change's files, then their direct relative imports, whose text mentions `name`: where a call to it can be. */
    callers(name: string): ts.SourceFile[] {
        if (!this.cwd) return [...this.parsed.values()].filter((source): source is ts.SourceFile => !!source && source.text.includes(name));
        const changed = this.changed.map(file => path.resolve(this.cwd!, file)).filter(file => this.text(file) !== undefined);
        const files = new Set(changed);
        for (const file of changed) for (const imported of this.importsOf(file)) files.add(imported);
        return [...files].filter(file => this.text(file)!.includes(name)).map(file => this.parse(file)).filter((s): s is ts.SourceFile => !!s);
    }

    private importsOf(file: string): string[] {
        const specifiers = [...this.text(file)!.matchAll(/\bfrom\s+['"](\.[^'"]+)['"]/g)].map(match => match[1]);
        const source = this.parse(file);
        return source ? specifiers.map(specifier => this.imported(source, specifier)?.fileName).filter((f): f is string => !!f) : [];
    }

    private parse(file: string): ts.SourceFile | undefined {
        if (!this.parsed.has(file)) {
            const text = this.text(file);
            this.parsed.set(file, text === undefined ? null : ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true));
        }
        return this.parsed.get(file) ?? undefined;
    }

    private text(file: string): string | undefined {
        if (!this.texts.has(file)) this.texts.set(file, readable(file));
        return this.texts.get(file) ?? undefined;
    }

    private inside(file: string): boolean {
        const relative = path.relative(this.cwd!, file);
        return !relative.startsWith('..') && !path.isAbsolute(relative) && !/(^|[\\/])node_modules[\\/]/.test(relative);
    }
}

function readable(file: string): string | null {
    try {
        return fs.statSync(file).isFile() ? fs.readFileSync(file, 'utf-8') : null;
    } catch {
        return null;
    }
}
