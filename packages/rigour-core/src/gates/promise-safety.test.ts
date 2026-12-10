import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PromiseSafetyGate } from './promise-safety.js';

describe('PromiseSafetyGate unhandled .then', () => {
    let cwd: string;
    beforeEach(() => { cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'promise-safety-')); });
    afterEach(() => { fs.rmSync(cwd, { recursive: true, force: true }); });

    async function thenFindings(code: string): Promise<number> {
        fs.writeFileSync(path.join(cwd, 'session.ts'), code);
        const failures = await new PromiseSafetyGate().run({ cwd });
        return failures.filter(f => f.details.includes('unhandled-then')).length;
    }

    it('flags a .then chain with no .catch', async () => {
        expect(await thenFindings('export function wake(p: Promise<number>) {\n  p.then(n => {\n    if (n > 1) log(n);\n  });\n}\ndeclare function log(n: number): void;\n')).toBe(1);
    });

    it('finds the .catch that closes a chain whose callback body has if and return statements', async () => {
        const code = [
            'export function wake(accepted: Promise<{ action: string }>) {',
            '  void accepted',
            '    .then(result => {',
            "      if (result.action === 'wake') {",
            '        return run();',
            '      }',
            '      return undefined;',
            '    })',
            '    .catch(() => {});',
            '}',
            'declare function run(): Promise<void>;',
        ].join('\n');
        expect(await thenFindings(code)).toBe(0);
    });
});

describe('PromiseSafetyGate unsafe parse in tests', () => {
    let cwd: string;
    beforeEach(() => { cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'promise-safety-parse-')); });
    afterEach(() => { fs.rmSync(cwd, { recursive: true, force: true }); });

    const put = (rel: string, body: string) => {
        fs.mkdirSync(path.dirname(path.join(cwd, rel)), { recursive: true });
        fs.writeFileSync(path.join(cwd, rel), body);
    };

    it('reports an unguarded parse in code, never in a test, where an uncaught parse error is the test failing', async () => {
        const parse = 'import json\n\ndef load(body):\n    return json.loads(body)\n';
        put('app/api.py', parse);
        put('tests/test_api.py', parse);
        put('app/conftest.py', parse);
        put('web/load.spec.ts', 'export const load = (s: string) => JSON.parse(s);\n');
        const failures = await new PromiseSafetyGate({ check_unsafe_parse: true }).run({ cwd });
        const parsed = failures.filter(f => f.details.includes('unsafe-parse')).map(f => f.files?.[0]);
        expect(parsed).toEqual(['app/api.py']);
    });
});

describe('PromiseSafetyGate on Python an agent wrote', () => {
    let cwd: string;
    beforeEach(() => { cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'promise-safety-py-')); });
    afterEach(() => { fs.rmSync(cwd, { recursive: true, force: true }); });

    async function findings(file: string, code: string): Promise<string> {
        fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
        fs.writeFileSync(path.join(cwd, file), code);
        return (await new PromiseSafetyGate().run({ cwd })).map(f => f.details).join('\n');
    }

    it('does not call an async generator that reads another with `async for` an async def that never awaits', async () => {
        const code = [
            'async def stream_review_events(source):',
            '    async for event in source.events():',
            '        if event.kind == "comment":',
            '            yield event.body',
            '        elif event.kind == "done":',
            '            return',
            '',
            'async def open_and_read(client):',
            '    async with client.session() as session:',
            '        rows = session.rows()',
            '        return list(rows)',
        ].join('\n');
        expect(await findings('hooks/review_api.py', code)).not.toContain('async-no-await');
    });

    it('flags an async def whose only await or async for is in a docstring, a comment, a string or a nested function', async () => {
        const code = [
            'async def summarise(rows):',
            '    """Callers await this; it used to',
            '    async for row in rows: and await each one."""',
            '    # await later',
            '    label = "await me"',
            '    async def inner():',
            '        await rows.close()',
            '    return [len(r) for r in rows]',
        ].join('\n');
        expect(await findings('hooks/summary.py', code)).toContain('async-no-await');
    });

    it('flags an async def whose only async for, async with or await is in a docstring, string, comment, nested function or nested class', async () => {
        const shapes: Record<string, string[]> = {
            docstring: ['    """Reads with', '    async for event in source.events():', '    """', '    rows = list(source)', '    return rows'],
            string: ['    note = "async with client.session() as s"', '    rows = list(source)', '    return rows'],
            comment: ['    # async for event in source.events(): too slow', '    rows = list(source)', '    return rows'],
            nested: ['    async def inner():', '        async for event in source.events():', '            await event.ack()', '    rows = list(source)', '    return rows'],
            nestedClass: ['    class Reader:', '        async def read(self):', '            await source.read()', '    rows = list(source)', '    return rows'],
        };
        for (const [shape, body] of Object.entries(shapes)) {
            const code = ['async def collect(source):', ...body].join('\n');
            expect(await findings(`hooks/collect_${shape}.py`, code), shape).toContain('async-no-await');
        }
    });

    it('reads an await inside an f-string field as an await, and the f-string\'s own text as text', async () => {
        const awaits = [
            'async def label(self, user_id):',
            '    prefix = "user"',
            '    name = self.names.get(user_id)',
            '    return f"{prefix}{await self.lookup(user_id)}"',
        ].join('\n');
        expect(await findings('hooks/label.py', awaits)).not.toContain('async-no-await');
        const nested = ['async def tag(self, row):', '    kind = row.kind', '    size = len(row)', '    return f\'{kind}: {(await self.meta(row))["name"]!r:>10}\''].join('\n');
        expect(await findings('hooks/tag.py', nested)).not.toContain('async-no-await');
        const text = ['async def note(row):', '    kind = row.kind', '    size = len(row)', '    return f"{{await}} {kind} await {size}"'].join('\n');
        expect(await findings('hooks/note.py', text)).toContain('async-no-await');
    });

    it('reads the code after a nested function as the outer function\'s own', async () => {
        const code = [
            'async def flush(queue):',
            '    def key(item):',
            '        return item.id',
            '    ordered = sorted(queue, key=key)',
            '    await queue.flush(ordered)',
        ].join('\n');
        expect(await findings('hooks/flush.py', code)).not.toContain('async-no-await');
    });

    it('still flags an async def that awaits nothing', async () => {
        const code = ['async def total(items):', '    count = 0', '    for item in items:', '        count += item', '    return count'].join('\n');
        expect(await findings('hooks/totals.py', code)).toContain('async-no-await');
    });

    it('does not read a requests.get written inside a string as an HTTP call', async () => {
        const code = [
            'SECRET_SNIPPETS = [',
            '    "token = requests.get(url, headers={\'Authorization\': key})",',
            "    'requests.post(\"https://api.example.test\", data=payload)',",
            ']',
            '',
            'def test_detects_secret_paths():',
            '    assert len(SECRET_SNIPPETS) == 2',
        ].join('\n');
        expect(await findings('tests/test_secretpaths.py', code)).not.toContain('unsafe-fetch');
    });

    it('flags a real call on a line that also holds the same text in a string', async () => {
        const code = ['import requests', '', 'def fetch(url):', '    response = requests.get(url, headers={"X-Note": "requests.get"})', '    return response.json()'].join('\n');
        expect(await findings('client/fetch_note.py', code)).toContain('unsafe-fetch');
    });

    it('does not read a call inside an f-string\'s braces (a known miss: the braces are masked as string)', async () => {
        const code = ['import requests', '', 'def describe(url):', '    text = f"{requests.get(url).text}"', '    return text'].join('\n');
        expect(await findings('client/describe.py', code)).not.toContain('unsafe-fetch');
    });

    it('still flags a real requests.get with no status check', async () => {
        const code = ['import requests', '', 'def fetch(url):', '    response = requests.get(url)', '    return response.json()'].join('\n');
        expect(await findings('client/fetch.py', code)).toContain('unsafe-fetch');
    });
});
