import { describe, expect, it } from 'vitest';
import { parseJsonc } from './jsonc.js';

describe('parseJsonc', () => {
    it('keeps /* and */ inside strings, and drops comments and trailing commas outside them', () => {
        const text = `{
  // a line comment
  "paths": { "@acme/telemetry/*": ["../telemetry/src/*"], /* a block comment */ },
  "include": ["src/**/*.ts"],
  "url": "https://example.test//x", // after a value
}`;
        expect(parseJsonc(text)).toEqual({ paths: { '@acme/telemetry/*': ['../telemetry/src/*'] }, include: ['src/**/*.ts'], url: 'https://example.test//x' });
    });

    it('keeps a comma or a quote escaped inside a string, and gives null for text that is not JSON', () => {
        expect(parseJsonc('{ "a": "x,]", "b": "say \\"hi\\" /* no */", }')).toEqual({ a: 'x,]', b: 'say "hi" /* no */' });
        expect(parseJsonc('{ "a": ')).toBeNull();
    });

    it('reads a file that starts with a UTF-8 byte order mark', () => {
        expect(parseJsonc('\uFEFF{ "compilerOptions": { "baseUrl": "." }, }')).toEqual({ compilerOptions: { baseUrl: '.' } });
        expect(parseJsonc('\uFEFF{ "a": 1 }')).toEqual({ a: 1 });
    });
});
