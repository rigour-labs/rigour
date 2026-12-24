import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HallucinatedImport } from './index.js';
import { checkPyImports } from './python-resolver.js';

let repo: string;
const write = (rel: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), body);
};
const projectFiles = (): Set<string> => {
    const found = new Set<string>();
    const walk = (dir: string) => {
        for (const entry of fs.readdirSync(path.join(repo, dir), { withFileTypes: true })) {
            const rel = dir ? `${dir}/${entry.name}` : entry.name;
            if (entry.isDirectory()) { if (entry.name !== '.venv') walk(rel); } else if (rel.endsWith('.py')) found.add(rel);
        }
    };
    walk('');
    return found;
};
const check = async (file: string) => {
    const found: HallucinatedImport[] = [];
    await checkPyImports(fs.readFileSync(path.join(repo, file), 'utf8'), file, repo, projectFiles(), found);
    return found;
};

beforeEach(() => { repo = fs.mkdtempSync(path.join(os.tmpdir(), 'py-imports-')); });
afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

describe('Python imports of packages', () => {
    it('finds a package kept in a folder of its own name, a module without __init__.py and a compiled one', async () => {
        write('src/shop_core/shop_core/__init__.py', '');
        write('src/shop_core/shop_core/cart.py', '');
        write('src/shop_core/shop_core/plugins/one.py', '');
        write('src/shop_core/shop_core/fast.pyi', '');
        write('tests/test_cart.py', 'import shop_core\nfrom shop_core.cart import total\nfrom shop_core.plugins import one\nfrom shop_core.fast import add\nfrom shop_core.basket import total\n');
        // A folder named like a package someone else wrote says nothing about that package.
        write('src/shop_core/shop_core/adapters/redis/__init__.py', '');
        write('requirements.txt', 'redis\n');
        write('tests/test_redis.py', 'from redis.asyncio import Redis\n');
        expect(await check('tests/test_redis.py')).toEqual([]);
        expect((await check('tests/test_cart.py')).map(f => f.importPath)).toEqual(['shop_core.basket']);
    });

    it('reports a made-up top-level package that no manifest declares, and nothing a manifest, the repository or the standard library supplies', async () => {
        write('requirements.txt', 'requests>=2.31\nPyYAML==6.0  # config\n-r requirements-dev.txt\nbeautifulsoup4\n');
        write('requirements-dev.txt', 'pytest\npython-dateutil\n');
        write('auditpy/__init__.py', '');
        write('auditpy/helpers.py', 'def get_json():\n    pass\n');
        write('tools/run.py', 'import sibling\n');
        write('tools/sibling.py', '');
        write('auditpy/client.py', [
            'import os, json',
            'import requests',
            'import yaml',
            'from bs4 import BeautifulSoup',
            'from dateutil import parser',
            'import pandas_turbo_frames',
            'from auditpy.helpers import get_json',
            'import setuptools',
            'try:',
            '    import ujson as json',
            'except ImportError:',
            '    pass',
            '"""',
            'import the config before calling get_json',
            '"""',
            'import numpy as np, scipy',
        ].join('\n'));
        const found = await check('auditpy/client.py');
        expect(found.map(f => [f.importPath, f.line, f.uncertain ?? false])).toEqual([
            ['pandas_turbo_frames', 6, false],
            ['numpy', 16, false],
            ['scipy', 16, false],
        ]);
        expect(found[0].reason).toContain('requirements.txt');
        expect(await check('tools/run.py')).toEqual([]);
    });

    it('reads pyproject, setup.cfg, Pipfile and lockfiles, and a virtualenv in the repository', async () => {
        write('pyproject.toml', '[project]\nname = "svc"\ndependencies = ["httpx>=0.27", "scikit-learn"]\n[dependency-groups]\ndev = ["ruff"]\n[tool.poetry.dependencies]\npython = "^3.12"\nopencv-python = "*"\n');
        write('setup.cfg', '[options]\ninstall_requires =\n    attrs>=23\n');
        write('Pipfile', '[packages]\nflask = "*"\n');
        write('poetry.lock', '[[package]]\nname = "urllib3"\nversion = "2.0"\n');
        write('.venv/lib/python3.12/site-packages/orjson/__init__.py', '');
        write('svc/app.py', 'import httpx\nimport sklearn\nimport cv2\nimport attr\nimport flask\nimport urllib3\nimport orjson\nimport made_up_sdk\n');
        expect((await check('svc/app.py')).map(f => f.importPath)).toEqual(['made_up_sdk']);
    });

    it('makes the finding a note when no manifest is found for the file', async () => {
        write('script.py', 'import pandas_turbo_frames\n');
        const found = await check('script.py');
        expect(found).toMatchObject([{ importPath: 'pandas_turbo_frames', uncertain: true }]);
    });

    it('lets a test file import pytest without declaring it', async () => {
        write('requirements.txt', 'requests\n');
        write('tests/test_api.py', 'import pytest\nimport requests\n');
        expect(await check('tests/test_api.py')).toEqual([]);
    });

    it('counts a distribution under the names it is imported by', async () => {
        write('requirements.txt', 'google-cloud-storage\npython-dotenv\nFlask-SQLAlchemy\nPillow\n');
        write('app.py', 'from google.cloud import storage\nimport dotenv\nimport flask_sqlalchemy\nfrom PIL import Image\n');
        expect(await check('app.py')).toEqual([]);
    });
});
