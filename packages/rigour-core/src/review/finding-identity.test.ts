import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Failure } from '../types/index.js';
import { identifyFinding, identifyFindings, lineReader, stableKeyMaterial } from './finding-identity.js';
import { findingKey, legacyFindingKey } from './quiet.js';

describe('key material', () => {
    it('leaves out every way a message names a line', () => {
        expect(stableKeyMaterial('Hallucinated imports in src/b.ts:\n  L3: import \'x\' — not installed')).toBe('Hallucinated imports in src/b.ts:\n  L: import \'x\' — not installed');
        expect(stableKeyMaterial("Use 'const' instead of 'var' in src/a.ts:12")).toBe("Use 'const' instead of 'var' in src/a.ts");
        expect(stableKeyMaterial('at src/notify.ts:2:14 fetch(url)')).toBe('at src/notify.ts fetch(url)');
        expect(stableKeyMaterial('High complexity detected in app.py at line 40')).toBe('High complexity detected in app.py at line');
        expect(stableKeyMaterial('lines 3-9 repeat lines 20 to 26')).toBe('lines repeat lines');
    });

    it('keeps what names the subject: a URL\'s port, a version, an identifier with digits', () => {
        expect(stableKeyMaterial('calls https://api.example.com:8080/v1 over http')).toBe('calls https://api.example.com:8080/v1 over http');
        expect(stableKeyMaterial("md5 and sha256 in 'lodash4' 1.2.3")).toBe("md5 and sha256 in 'lodash4' 1.2.3");
    });

    it('reads counts, percentages and sizes as N', () => {
        expect(stableKeyMaterial('`a.ts` went from 500 to 502 lines in this change, over `max_file_lines` (500).')).toBe('`a.ts` went from N to N lines in this change, over `max_file_lines` (500).');
        expect(stableKeyMaterial('naming deviates 73% from typescript baseline')).toBe('naming deviates N% from typescript baseline');
        expect(stableKeyMaterial('deviates 12.5 % now')).toBe('deviates N% now');
        expect(stableKeyMaterial("Function 'f' has 4 near-identical copies across 3 files")).toBe("Function 'f' has N near-identical copies across N files");
        expect(stableKeyMaterial('2 return statement(s) added (was 3, now 5)')).toBe('N return statement(s) added (was N, now N)');
    });
});

describe('a finding keyed on the code at its line', () => {
    let cwd: string;
    beforeEach(() => { cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'finding-identity-')); });
    afterEach(() => { fs.rmSync(cwd, { recursive: true, force: true }); });

    const varFinding = (line: number): Failure => ({
        id: 'STALENESS_NO_VAR', title: "Stale 'var' keyword", details: `Use 'const' or 'let' instead of 'var' in src/a.ts:${line}`, files: ['src/a.ts'], line,
    });

    it('keeps its key when lines are added above it, and two findings on different code stay two', () => {
        fs.mkdirSync(path.join(cwd, 'src'));
        fs.writeFileSync(path.join(cwd, 'src/a.ts'), 'var a = 1;\nvar b = 2;\n');
        const [a, b] = identifyFindings(cwd, [varFinding(1), varFinding(2)]);
        expect(findingKey(a)).not.toBe(findingKey(b));
        fs.writeFileSync(path.join(cwd, 'src/a.ts'), '// new\n// lines\nvar a = 1;\nvar b = 2;\n');
        const [movedA, movedB] = identifyFindings(cwd, [varFinding(3), varFinding(4)]);
        expect([findingKey(movedA), findingKey(movedB)]).toEqual([findingKey(a), findingKey(b)]);
        // The key a dismissal was recorded with before: the message as the check wrote it.
        expect(legacyFindingKey(a)).toBe(legacyFindingKey(varFinding(1)));
        expect(legacyFindingKey(movedA)).not.toBe(legacyFindingKey(a));
    });

    it('tells apart the same statement in two functions, and twice in one, and keeps each key when code moves above it', () => {
        fs.mkdirSync(path.join(cwd, 'src'));
        const file = (above: string) => `${above}function load() {\n  var value = 1;\n  var value = 1;\n}\nfunction save() {\n  var value = 1;\n}\n`;
        fs.writeFileSync(path.join(cwd, 'src/a.ts'), file(''));
        const keys = identifyFindings(cwd, [varFinding(2), varFinding(3), varFinding(6)]).map(findingKey);
        expect(new Set(keys).size).toBe(3);
        fs.writeFileSync(path.join(cwd, 'src/a.ts'), file('// new\n// lines\n'));
        expect(identifyFindings(cwd, [varFinding(4), varFinding(5), varFinding(8)]).map(findingKey)).toEqual(keys);
    });

    it('takes the line from the message when the finding carries none', () => {
        const read = (_file: string, line: number) => (line === 40 ? 'def handler(request):' : undefined);
        const python: Failure = { id: 'SECURITY_ISSUE', title: 'eval', details: 'Security issue in app.py at line 40: eval', files: ['app.py'] };
        expect(identifyFinding(python, read).keyDetails).toBe('Security issue in app.py at line: eval\u0000def handler(request):');
    });

    it('leaves a finding its check keyed, and one whose message names no line, as they are', () => {
        const read = lineReader(cwd);
        const keyed: Failure = { ...varFinding(1), keyDetails: 'var a' };
        const plain: Failure = { id: 'x', title: 'x', details: 'no line here', files: ['src/a.ts'], line: 1 };
        expect(identifyFinding(keyed, read)).toBe(keyed);
        expect(identifyFinding(plain, read)).toBe(plain);
        // A message with nothing volatile keeps the key it always had.
        expect(findingKey(plain)).toBe(legacyFindingKey(plain));
    });

    it('keys on the message alone when the file cannot be read', () => {
        expect(identifyFinding(varFinding(9), lineReader(cwd)).keyDetails).toBe("Use 'const' or 'let' instead of 'var' in src/a.ts");
    });
});
