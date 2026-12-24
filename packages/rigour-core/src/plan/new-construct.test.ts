/** What a change adds that acts without a condition of its own, and the ordinary edits that must never be taken for it. */
import { describe, expect, it } from 'vitest';
import { unlisted } from './new-behaviour.js';
import { account } from './plan-behaviours.js';
import { planDiff } from './plan-diff.js';
import { approved, changed, repoWith, type Repo } from './test-helpers.test-support.js';

const found = (signals: ReturnType<typeof changed>) => signals.map(s => `${s.line} ${s.kind}`);

const PY = `from .store import load, save


def sync(name):
    row = load(name)
    row["count"] += 1
    save(name, row)
    return row
`;
/** The body of `sync`, with something else in it. */
const inSync = (body: string, head = '') => `${head}${PY.slice(0, PY.indexOf('    row ='))}${body}    return row\n`;
const REST = '    row = load(name)\n    row["count"] += 1\n    save(name, row)\n';

const TS = `import { load, save } from './store';

export async function sync(name: string) {
    const row = await load(name);
    row.count += 1;
    await save(name, row);
    return row;
}
`;
const inTs = (body: string, head = '') => `${head}${TS.replace('    const row = await load(name);\n', body)}`;
const LOAD = '    const row = await load(name);\n';

const NEW: Array<[string, file: string, before: string, after: string, expected: string[]]> = [
    ['Python: a module\'s lock', 'job.py', PY, inSync('    with _lock:\n        row = load(name)\n        row["count"] += 1\n        save(name, row)\n', 'from threading import Lock\n\n_lock = Lock()\n'), ['3 lock']],
    ['Python: a lock on the object', 'job.py', 'class Job:\n    def __init__(self):\n        self.rows = 1\n', 'import threading as th\n\n\nclass Job:\n    def __init__(self):\n        self.rows = 1\n        self._lock = th.RLock()\n', ['7 lock']],
    ['Python: a file lock', 'job.py', PY, inSync(`    fcntl.flock(name, fcntl.LOCK_EX)\n${REST}`, 'import fcntl\n'), ['6 lock']],
    ['Python: a thread', 'job.py', PY, inSync(`${REST}    threading.Thread(target=save, args=(name, row), daemon=True).start()\n`, 'import threading\n'), ['9 background work']],
    ['Python: a pool of threads', 'job.py', PY, inSync(`    with ThreadPoolExecutor(4) as pool:\n        row = pool.submit(load, name).result()\n`, 'from concurrent.futures import ThreadPoolExecutor\n'), ['6 background work']],
    ['Python: a task nobody waits for', 'job.py', 'async def sync(name):\n    await save(name)\n', 'import asyncio\n\n\nasync def sync(name):\n    asyncio.create_task(save(name))\n', ['5 background work']],
    ['Python: a timer', 'job.py', PY, inSync(`${REST}    threading.Timer(5, save, [name, row]).start()\n`, 'import threading\n'), ['9 timer']],
    ['Python: a wait', 'job.py', PY, inSync(`    time.sleep(1)\n${REST}`, 'import time\n'), ['6 timer']],
    ['Python: a wait that others work through', 'job.py', 'async def sync(name):\n    await save(name)\n', 'import anyio\n\n\nasync def sync(name):\n    await anyio.sleep(2)\n    await save(name)\n', ['5 timer']],
    ['Python: a cached function', 'job.py', PY, PY.replace('def sync', '@lru_cache(maxsize=None)\ndef sync').replace('from .store', 'from functools import lru_cache\n\nfrom .store'), ['6 cache']],
    ['Python: a cache of the module\'s own', 'job.py', PY, inSync('    row = _cache.setdefault(name, load(name))\n    save(name, row)\n', '_cache: dict[str, dict] = {}\n'), ['1 cache']],
    ['Python: state a function fills', 'job.py', PY, inSync(`${REST}    _seen.add(name)\n`, '_seen = set()\n'), ['1 shared state']],
    ['Python: a global', 'job.py', PY, inSync(`    global _last\n${REST}    _last = name\n`, '_last = None\n'), ['1 shared state']],
    ['Python: state every object shares', 'job.py', 'class Job:\n    def run(self, name):\n        return name\n', 'class Job:\n    names = []\n\n    def run(self, name):\n        self.names.append(name)\n        return name\n', ['2 shared state']],
    ['Python: a loop that tries again', 'job.py', PY, inSync('    for attempt in range(3):\n        try:\n            row = load(name)\n            break\n        except OSError:\n            time.sleep(attempt)\n', 'import time\n'), ['6 retry']],
    ['Python: the same without a word for it', 'job.py', PY, inSync('    while True:\n        try:\n            row = load(name)\n            break\n        except OSError:\n            continue\n'), ['5 retry']],
    ['Python: a retry by decorator', 'job.py', PY, PY.replace('def sync', '@tenacity.retry(stop=tenacity.stop_after_attempt(3))\ndef sync').replace('from .store', 'import tenacity\n\nfrom .store'), ['6 retry']],
    ['TypeScript: a mutex', 'src/job.ts', TS, inTs(`    const row = await lock.runExclusive(() => load(name));\n`, "import { Mutex } from 'async-mutex';\nconst lock = new Mutex();\n"), ['2 lock']],
    ['TypeScript: state a function fills', 'src/job.ts', TS, inTs(`    seen.add(name);\n${LOAD}`, 'const seen = new Set<string>();\n'), ['1 shared state']],
    ['TypeScript: a variable of the module a function sets', 'src/job.ts', TS, inTs(`    running = true;\n${LOAD}`, 'let running = false;\n'), ['1 shared state']],
    ['TypeScript: a cache', 'src/job.ts', TS, inTs('    const row = rowCache[name] ??= await load(name);\n', 'const rowCache: Record<string, Row> = {};\n'), ['1 cache']],
    ['TypeScript: a cache on the object', 'src/job.ts', 'export class Job {\n    run() { return 1; }\n}\n', 'export class Job {\n    private readonly cache = new Map<string, number>();\n    run() { return 1; }\n}\n', ['2 cache']],
    ['TypeScript: a timer', 'src/job.ts', TS, inTs(`    setInterval(() => save(name, {}), 5000);\n${LOAD}`), ['4 timer']],
    ['TypeScript: a wait', 'src/job.ts', TS, inTs(`    await new Promise(done => setTimeout(done, 100));\n${LOAD}`), ['4 timer']],
    ['TypeScript: a worker', 'src/job.ts', TS, inTs(`    new Worker('./job.js', { workerData: name });\n${LOAD}`, "import { Worker } from 'node:worker_threads';\n"), ['5 background work']],
    ['TypeScript: a loop that tries again', 'src/job.ts', TS, inTs('    let row!: Row;\n    for (let attempt = 0; attempt < 3; attempt++) {\n        try { row = await load(name); break; } catch { /* again */ }\n    }\n'), ['5 retry']],
    ['TypeScript: the same without a word for it', 'src/job.ts', TS, inTs('    while (true) {\n        try { return await load(name); } catch (error) { report(error); }\n    }\n'), ['4 retry']],
    ['TypeScript: a retry by a helper', 'src/job.ts', TS, inTs('    const row = await withRetry(() => load(name));\n'), ['4 retry']],
    ['JavaScript: a debounce', 'src/job.js', 'export const go = save;\n', "import { debounce } from 'lodash';\nexport const go = debounce(save, 200);\n", ['2 timer']],
];

const ORDINARY: Array<[string, file: string, before: string, after: string]> = [
    ['Python: an import of a helper of the project', 'job.py', PY, PY.replace('load, save', 'clean, load, save').replace('load(name)', 'clean(load(name))')],
    ['Python: an import from the standard library', 'job.py', PY, inSync(`${REST}    row["at"] = datetime.now().isoformat()\n`, 'from datetime import datetime\n')],
    ['Python: a threading import that only names a type', 'job.py', PY, inSync(REST, 'from threading import Lock\n').replace('sync(name)', 'sync(name, lock: Lock)')],
    ['Python: a lock that was there, taken in one more place', 'job.py', `import threading\n\n_lock = threading.Lock()\n${PY}`, `import threading\n\n_lock = threading.Lock()\n${inSync('    with _lock:\n        row = load(name)\n        row["count"] += 1\n        save(name, row)\n')}`],
    ['Python: a table of constants', 'job.py', PY, inSync('    row = load(NAMES[name])\n    save(name, row)\n', 'NAMES = {"a": "Ann", "b": "Bob"}\n')],
    ['Python: an empty constant nobody fills', 'job.py', PY, inSync('    row = load(name) or NOTHING\n    save(name, row)\n', 'NOTHING = {}\n')],
    ['Python: names the module gives out', 'job.py', PY, `__all__ = ["sync"]\n${PY}`],
    ['Python: a type', 'job.py', PY, `from typing import TypedDict\n\n\nclass Row(TypedDict):\n    count: int\n\n\n${PY}`],
    ['Python: a dataclass with a list of its own', 'job.py', 'class Job:\n    name: str\n', 'from dataclasses import dataclass, field\n\n\n@dataclass\nclass Job:\n    name: str\n    tags: list = field(default_factory=list)\n'],
    ['Python: a logger and a log line', 'job.py', PY, inSync(`${REST}    logger.info("synced %s", name)\n`, 'import logging\n\nlogger = logging.getLogger(__name__)\n')],
    ['Python: a list a function fills for itself', 'job.py', PY, inSync('    seen = {}\n    rows = []\n    for part in name:\n        rows.append(load(part))\n        seen[part] = 1\n    row = rows\n')],
    ['Python: a loop over what there is', 'job.py', PY, inSync('    for part in name:\n        try:\n            row = load(part)\n        except OSError:\n            log(part)\n')],
    ['Python: a turn for the others', 'job.py', 'async def sync(name):\n    await save(name)\n', 'import anyio\n\n\nasync def sync(name):\n    await anyio.sleep(0)\n    await save(name)\n'],
    ['Python: a counting loop', 'job.py', PY, inSync('    for i in range(3):\n        row = load(name[i])\n')],
    ['Python: the first of several that works', 'job.py', PY, inSync('    for i in range(3):\n        try:\n            return load(name[i])\n        except OSError:\n            pass\n')],
    ['Python: login attempts and entries, which are data', 'job.py', PY, inSync('    for attempt in load(name)["attempts"]:\n        row = attempt\n    while row["entries"]:\n        row = row["entries"].pop()\n')],
    ['Python: a lock of the project\'s own domain', 'job.py', PY, inSync('    row = Lock(name, Thread(name), Timer(name), Event(name))\n', 'from .doors import Event, Lock, Thread, Timer\n')],
    ['Python: words in a docstring, a comment and a message', 'job.py', PY, inSync(`    """Takes no threading.Lock().\n\n    time.sleep(5) is not called, @lru_cache is not used.\n    """\n    # threading.Lock() would be too slow\n${REST}    print("time.sleep(5) threading.Lock()")\n`, 'import threading, time\n')],
    ['Python: a wait of another length', 'job.py', `import time\n${inSync(`    time.sleep(1)\n${REST}`)}`, `import time\n${inSync(`    time.sleep(2)\n${REST}`)}`],
    ['Python: a lock under another name', 'job.py', `import threading\n\n_lock = threading.Lock()\n${inSync('    with _lock:\n        row = load(name)\n')}`, `import threading\n\n_guard = threading.Lock()\n${inSync('    with _guard:\n        row = load(name)\n')}`],
    ['Python: state that got a type', 'job.py', `_seen = set()\n${inSync(`${REST}    _seen.add(name)\n`)}`, `_seen: set[str] = set()\n${inSync(`${REST}    _seen.add(name)\n`)}`],
    ['Python: a test', 'tests/test_job.py', PY, `import threading\nimport time\n\n_lock = threading.Lock()\n${inSync(`    time.sleep(1)\n${REST}`)}`],
    ['TypeScript: an import of a helper of the project', 'src/job.ts', TS, inTs('    const row = clean(await load(name));\n', "import { clean } from './clean';\n")],
    ['TypeScript: a type', 'src/job.ts', TS, `import type { Mutex } from 'async-mutex';\nexport interface Row { lock?: Mutex; retry: number }\n${TS}`],
    ['TypeScript: a table of constants', 'src/job.ts', TS, inTs('    const row = await load(NAMES[name]);\n', "const NAMES: Record<string, string> = { a: 'Ann' };\nconst KINDS = new Set(['a', 'b']);\n")],
    ['TypeScript: a list a function fills for itself', 'src/job.ts', TS, inTs(`    const rows: Row[] = [];\n    rows.push(await load(name));\n    let last = 0;\n    last += rows.length;\n${LOAD}`)],
    ['TypeScript: a name of its own that the module has too', 'src/job.ts', TS, inTs(`    const parts: string[] = [];\n    parts.push(name);\n${LOAD}`, 'const parts: string[] = [];\n')],
    ['TypeScript: a lock that was there, taken in one more place', 'src/job.ts', `const lock = new Mutex();\n${TS}`, `const lock = new Mutex();\n${inTs('    const row = await lock.runExclusive(() => load(name));\n')}`],
    ['TypeScript: a logger and a log line', 'src/job.ts', TS, inTs(`    log.info(name);\n${LOAD}`, "import { logger } from './logger';\nconst log = logger.child({ part: 'sync' });\n")],
    ['TypeScript: a loop over what there is', 'src/job.ts', TS, inTs(`    for (const part of name.split(',')) {\n        try { await load(part); } catch { log(part); }\n    }\n${LOAD}`)],
    ['TypeScript: a counting loop, and entries', 'src/job.ts', TS, inTs(`    for (let i = 0; i < 3; i++) await load(name + i);\n    for (let e = 0; e < entries.length; e++) await load(entries[e]);\n${LOAD}`)],
    ['TypeScript: the first folder up that works', 'src/job.ts', TS, inTs(`    for (let dir = name; ; dir = up(dir)) {\n        try { return await load(dir); } catch { report(dir); }\n    }\n`)],
    ['TypeScript: a retry button', 'src/job.tsx', 'export const Row = () => <p>x</p>;\n', 'export const Row = ({ retry }: Props) => <button onClick={() => retry()}>Again</button>;\n'],
    ['TypeScript: hooks that remember a value', 'src/job.tsx', 'export function Row() {\n    return <p>x</p>;\n}\n', "import { useMemo, useState } from 'react';\nexport function Row() {\n    const [open, setOpen] = useState(false);\n    const rows = useMemo(() => [1], []);\n    return <p onClick={() => setOpen(true)}>{rows}</p>;\n}\n"],
    ['TypeScript: an object with an array field', 'src/job.ts', 'export class Job {\n    name = 1;\n}\n', 'export class Job {\n    name = 1;\n    tags: string[] = [];\n    add(tag: string) { this.tags.push(tag); }\n}\n'],
    ['TypeScript: words in a comment and a message', 'src/job.ts', TS, inTs(`    // new Mutex() or setTimeout(...) would be too slow\n    log('setTimeout(() => {}) new Mutex()');\n${LOAD}`)],
    ['TypeScript: a wait of another length', 'src/job.ts', inTs(`    await new Promise(done => setTimeout(done, 100));\n${LOAD}`), inTs(`    await new Promise(done => setTimeout(done, 200));\n${LOAD}`)],
    ['TypeScript: state under another name', 'src/job.ts', inTs(`    seen.add(name);\n${LOAD}`, 'const seen = new Set<string>();\n'), inTs(`    known.add(name);\n${LOAD}`, 'const known = new Set<string>();\n')],
    ['TypeScript: a test', 'src/job.test.ts', '', "const seen = new Set();\nit('waits', async () => { seen.add(1); await new Promise(done => setTimeout(done, 5)); });\n"],
];

describe('a new construct', () => {
    it.each(NEW)('%s', (_name, file, before, after, expected) => {
        expect(found(changed(file, before, after))).toEqual(expected);
    });

    it.each(ORDINARY)('is not %s', (_name, file, before, after) => {
        expect(found(changed(file, before, after)).filter(at => !at.endsWith('public function'))).toEqual([]);
    });

    it('is part of the one behaviour of a file the change made', () => {
        const [, file, , after] = NEW[0];
        expect(found(changed(file, '', after))).toEqual(['7 public function']);
    });

    it('state belongs to the condition that looks at it; a lock never hides behind one', () => {
        const once = inSync(`    if name in _seen:\n        return None\n    _seen.add(name)\n${REST}`, '_seen = set()\n');
        expect(changed('job.py', PY, once)).toMatchObject([{ kind: 'early return', also: ['_seen = set()'] }]);
        const both = inSync(`    if not _lock.acquire(blocking=False):\n        return None\n${REST}`, 'import threading\n\n_lock = threading.Lock()\n');
        expect(found(changed('job.py', PY, both))).toEqual(['3 lock', '8 early return']);
    });

    it('is on the list when the line that makes it is, or one that uses it', () => {
        const signals = changed(NEW[0][1], PY, NEW[0][3]);
        for (const code of ['_lock = Lock()', 'with _lock:']) expect(unlisted(signals, [{ where: [{ file: 'job.py', code }] }])).toEqual([]);
        expect(unlisted(signals, [{ where: [{ file: 'job.py', code: 'row = load(name)' }] }])).toHaveLength(1);
    });
});

/** What the finish names of a change under a plan, in a real repository. */
function missingUnder(plan: string, before: Record<string, string>, after: Record<string, string>): string[] {
    const repo: Repo = repoWith(before);
    const here = approved(repo, plan);
    for (const [file, text] of Object.entries(after)) repo.write(file, text);
    return account(here, planDiff(here)!).missing.map(s => `${s.file}:${s.line} ${s.kind}`);
}

describe('a construct the plan speaks of', () => {
    const LOCKED = { 'job.py': NEW[0][3] };
    const under = (plan: string) => missingUnder(plan, { 'job.py': PY }, LOCKED);

    it('is asked about when the plan says nothing of it, or does not want it', () => {
        const asked = ['job.py:3 lock'];
        expect(under('1. Count each sync in `job.py`')).toEqual(asked);
        expect(under('1. Count each sync in `job.py`\n\n## Not included\n- Taking a lock')).toEqual(asked);
        expect(under('1. Count each sync in `job.py`, without adding a lock')).toEqual(asked);
        expect(under('1. Unblock the clock in `job.py`')).toEqual(asked);
    });

    it('is the plan\'s when its words ask for it, or name it', () => {
        for (const words of ['Take a lock around the count', 'Make the count thread-safe', 'Two workers must not count at the same time', 'No concurrent counts', 'Keep the rest without a cache, and lock the row', 'Hold `_lock` while counting']) {
            expect(under(`1. ${words} in \`job.py\``), words).toEqual([]);
        }
    });

    it('a condition is still listed, whatever the plan says', () => {
        expect(missingUnder('1. Cache rows and skip empty names in `job.py`', { 'job.py': PY }, { 'job.py': inSync(`    if not name:\n        return None\n${REST}`) })).toEqual(['job.py:5 early return']);
    });
});

describe('a package the repository did not have', () => {
    const BEFORE = {
        'package.json': '{"name":"shop","dependencies":{"zod":"^3.0.0"}}', 'tsconfig.json': '{"compilerOptions":{"paths":{"@app/*":["./src/*"]}}}', 'packages/core/package.json': '{"name":"@shop/core"}',
        'src/used.ts': "import dayjs from 'dayjs';\nexport const now = () => dayjs();\n", 'src/job.ts': TS, 'src/lib/text.ts': 'export const a = 1;\n',
        'requirements.txt': '# the constructor of a client\nPyYAML==6.0\nrequests>=2\n', 'app/__init__.py': '', 'app/used.py': 'import httpx\n', 'app/store.py': '', 'app/job.py': PY,
    };
    const missing = (file: string, head: string) => missingUnder('1. Count in `src/job.ts` and `app/job.py`', BEFORE, { [file]: `${head}\n${file.endsWith('.py') ? PY : TS}` });

    it.each([['src/job.ts', "import got from 'got';"], ['src/job.ts', "import { get } from '@scope/http/client';"], ['src/job.ts', "const got = require('got');"], ['app/job.py', 'import redis'], ['app/job.py', 'from redis.client import Redis']])('is named: %s, %s', (file, head) => {
        expect(missing(file, head)).toEqual([`${file}:1 new dependency`]);
    });

    it.each([
        ['src/job.ts', "import { z } from 'zod';"], ['src/job.ts', "import dayjs from 'dayjs';"], ['src/job.ts', "import { a } from '@app/lib/text';"], ['src/job.ts', "import { a } from '@/lib/text';"],
        ['src/job.ts', "import { b } from '@shop/core/b';"], ['src/job.ts', "import { a } from 'src/lib/text';"], ['src/job.ts', "import fs from 'node:fs';\nimport path from 'path';"], ['src/job.ts', "import type { Got } from 'got';\nimport { type Options } from 'got';"],
        ['app/job.py', 'import yaml'], ['app/job.py', 'import requests, json'], ['app/job.py', 'import httpx'], ['app/job.py', 'from app.store import load'], ['app/job.py', 'from . import store'], ['app/job.py', 'from __future__ import annotations'],
    ])('is none that was there: %s, %s', (file, head) => {
        expect(missing(file, head)).toEqual([]);
    });

    it('is the plan\'s when the plan names it', () => {
        expect(missingUnder('1. Keep the count in redis, in `app/job.py`', BEFORE, { 'app/job.py': `import redis\n${PY}` })).toEqual([]);
    });
});
