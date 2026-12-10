import { describe, expect, it } from 'vitest';
import { diffInScope } from './scoped-diff.js';

const section = (file: string, header = `--- a/${file}\n+++ b/${file}`) => `diff --git a/${file} b/${file}\nindex 1..2 100644\n${header}\n@@ -1 +1 @@\n-old\n+new\n`;

describe('a diff cut to --files', () => {
    it('keeps only the sections of files the scope names, a deleted one included', () => {
        const deleted = section('src/gone.ts', '--- a/src/gone.ts\n+++ /dev/null');
        const diff = section('src/a.ts') + section('src/b.ts') + deleted + section('lib/c.ts');
        expect(diffInScope(diff, ['src/a.ts'])).toBe(section('src/a.ts'));
        expect(diffInScope(diff, ['src/**/*'])).toBe(section('src/a.ts') + section('src/b.ts') + deleted);
        expect(diffInScope(diff, ['nothing/here.ts'])).toBe('');
    });

    it('reads a path Git quotes (non-ASCII characters) and a rename by either of its names', () => {
        const quoted = 'diff --git "a/spec/caf\\303\\251.test.ts" "b/spec/caf\\303\\251.test.ts"\nindex 1..2 100644\n--- "a/spec/caf\\303\\251.test.ts"\n+++ "b/spec/caf\\303\\251.test.ts"\n@@ -1 +1 @@\n-old\n+new\n';
        expect(diffInScope(quoted + section('src/a.ts'), ['spec/**/*'])).toBe(quoted);
        const renamed = 'diff --git a/old/x.ts b/new/x.ts\nsimilarity index 100%\nrename from old/x.ts\nrename to new/x.ts\n';
        expect(diffInScope(renamed, ['old/x.ts'])).toBe(renamed);
        expect(diffInScope(renamed, ['new/x.ts'])).toBe(renamed);
    });
});
