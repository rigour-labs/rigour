/**
 * What a Python file may import besides the standard library and the repository's own modules: the packages its
 * manifests declare (requirements*.txt, pyproject.toml, setup.cfg, setup.py, Pipfile, conda's environment.yml,
 * tox.ini), the packages its lockfiles pin (poetry.lock, uv.lock, pdm.lock, Pipfile.lock) and the modules a
 * virtualenv inside the repository holds. Read from disk only: nothing is fetched.
 *
 * A distribution's name is not always its import name (`PyYAML` is `yaml`, `beautifulsoup4` is `bs4`), so each
 * declared name stands for every import name it may have: its own, a table of the well-known exceptions, and the
 * name without a `python-`/`py` prefix or a `-binary`-style suffix. Erring that way can only miss an import, never
 * report a real one.
 */
import fs from 'node:fs';
import path from 'node:path';
import { FileScanner } from '../../utils/scanner.js';

export interface PythonEnvironment {
    /** Repository-relative folders that hold a Python manifest (`.` for the root). */
    manifestDirs: string[];
    /** The manifest files read, for naming them in a finding. */
    manifests: string[];
    /** Import names the manifests and lockfiles declare, lower case. */
    declared: Set<string>;
    /** Top-level modules a virtualenv in the repository holds, lower case. */
    installed: Set<string>;
}

const MANIFESTS = [
    '**/pyproject.toml', '**/setup.py', '**/setup.cfg', '**/Pipfile', '**/Pipfile.lock', '**/poetry.lock', '**/uv.lock',
    '**/pdm.lock', '**/*requirements*.txt', '**/requirements/**/*.txt', '**/constraints*.txt', '**/environment.yml',
    '**/environment.yaml', '**/tox.ini',
];
const IGNORE = ['**/node_modules/**', '**/.venv/**', '**/venv/**', '**/.tox/**', '**/site-packages/**', '**/.git/**'];
/** Files that make their folder a Python project, as opposed to a lockfile or a tool's config alone. */
const PROJECT_MANIFEST = /(^|\/)(pyproject\.toml|setup\.py|setup\.cfg|Pipfile|environment\.ya?ml|[^/]*requirements[^/]*\.txt)$|(^|\/)requirements\/[^/]+\.txt$/;
const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;
const VENV_DIRS = ['.venv', 'venv', 'env', '.env'];

/** A requirement (PEP 508): a name, then optional extras, a version, a marker or a URL. */
const REQUIREMENT = /^([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)\s*(?:\[[^\]]*\])?\s*(?:[<>=!~;@(,].*)?$/;

/** Distributions whose import name is not their own. */
const IMPORT_NAMES: Record<string, string[]> = {
    pyyaml: ['yaml'], beautifulsoup4: ['bs4'], pillow: ['pil'], 'scikit-learn': ['sklearn'], 'scikit-image': ['skimage'],
    'python-dateutil': ['dateutil'], protobuf: ['google'], attrs: ['attr', 'attrs'], 'python-dotenv': ['dotenv'],
    pyjwt: ['jwt'], mysqlclient: ['mysqldb'], 'psycopg2-binary': ['psycopg2'], pycryptodome: ['crypto'],
    pycryptodomex: ['cryptodome'], pyopenssl: ['openssl'], 'python-multipart': ['multipart', 'python_multipart'],
    pyserial: ['serial'], pyusb: ['usb'], setuptools: ['setuptools', 'pkg_resources', '_distutils_hack'],
    'python-jose': ['jose'], 'python-magic': ['magic'], 'discord.py': ['discord'], 'websocket-client': ['websocket'],
    pywin32: ['win32api', 'win32con', 'win32gui', 'win32com', 'win32file', 'win32process', 'pywintypes', 'win32event', 'win32service'],
    pygobject: ['gi'], ipython: ['ipython'], 'python-levenshtein': ['levenshtein'], pyzmq: ['zmq'], pygithub: ['github'],
    'python-telegram-bot': ['telegram'], slackclient: ['slack'], grpcio: ['grpc'], 'grpcio-tools': ['grpc_tools'],
    'grpcio-status': ['grpc_status'], 'python-json-logger': ['pythonjsonlogger'], 'django-cors-headers': ['corsheaders'],
    djangorestframework: ['rest_framework'], 'django-filter': ['django_filters'], 'django-environ': ['environ'],
    pyhamcrest: ['hamcrest'], 'msgpack-python': ['msgpack'], 'google-api-python-client': ['googleapiclient', 'apiclient'],
    pymupdf: ['fitz', 'pymupdf'], 'python-docx': ['docx'], 'python-pptx': ['pptx'], pyinstaller: ['pyinstaller'],
    'apache-airflow': ['airflow'], 'apache-beam': ['apache_beam'], pymongo: ['pymongo', 'bson', 'gridfs'], dnspython: ['dns'],
    cffi: ['cffi', '_cffi_backend'], 'python-ldap': ['ldap', 'ldapurl', 'ldif'], pywavelets: ['pywt'], gitpython: ['git'],
    pyopengl: ['opengl'], pycairo: ['cairo'], pyxdg: ['xdg'], 'python-socketio': ['socketio'], 'python-engineio': ['engineio'],
    'opensearch-py': ['opensearchpy'], 'paho-mqtt': ['paho'], pyobjc: ['objc', 'foundation', 'appkit'], 'typing-extensions': ['typing_extensions'],
    'mkdocs-material': ['material'], 'ruamel.yaml': ['ruamel'], 'jack-client': ['jack'], 'python-slugify': ['slugify'],
    'pyasn1-modules': ['pyasn1_modules'], 'google-cloud-storage': ['google'], 'azure-identity': ['azure'], 'opencv-python': ['cv2'],
    'opencv-python-headless': ['cv2'], 'opencv-contrib-python': ['cv2'], 'opencv-contrib-python-headless': ['cv2'],
    'faiss-cpu': ['faiss'], 'faiss-gpu': ['faiss'], 'tensorflow-cpu': ['tensorflow'], 'tensorflow-gpu': ['tensorflow'],
    'scikit-build': ['skbuild'], 'pysocks': ['socks', 'sockshandler'], 'pyproject-hooks': ['pyproject_hooks'],
    'markdown-it-py': ['markdown_it'], 'mdit-py-plugins': ['mdit_py_plugins'], 'linkify-it-py': ['linkify_it'],
    'sentry-sdk': ['sentry_sdk'], 'qdrant-client': ['qdrant_client'], 'pinecone-client': ['pinecone'], 'llama-index': ['llama_index'],
    'llama-cpp-python': ['llama_cpp'], 'ruff': [], 'black': ['black', 'blib2to3'], 'pytest': ['pytest', '_pytest', 'py'],
};

/** Read as its own entry: a word like `constructor` is not one of the table's. */
const known = (name: string): string[] | undefined => (Object.hasOwn(IMPORT_NAMES, name) ? IMPORT_NAMES[name] : undefined);

/** Every import name a declared distribution may have, lower case. */
export function importNamesOf(distribution: string): string[] {
    const name = distribution.toLowerCase();
    const canonical = name.replace(/[-_.]+/g, '-');
    const names = new Set([name, canonical.replace(/-/g, '_'), ...(known(canonical) ?? known(name) ?? [])]);
    const stripped = canonical.replace(/^(?:python|py)-/, '').replace(/-(?:python|py|binary|headless|contrib|cpu|gpu|client|sdk|lib)$/, '');
    names.add(stripped.replace(/-/g, '_'));
    if (/^py[a-z]{3,}/.test(stripped)) names.add(stripped.slice(2).replace(/-/g, '_'));
    // A namespace's first part: `google-cloud-storage` is imported as `google.cloud.storage`, `zope.interface` as `zope.interface`.
    names.add(canonical.split('-')[0]);
    return [...names].filter(Boolean);
}

const cache = new WeakMap<Set<string>, Promise<PythonEnvironment>>();

/** The environment of a run: read once per set of project files, which each run makes afresh. */
export function pythonEnvironment(cwd: string, runKey: Set<string>): Promise<PythonEnvironment> {
    let found = cache.get(runKey);
    if (!found) {
        found = readEnvironment(cwd);
        cache.set(runKey, found);
    }
    return found;
}

async function readEnvironment(cwd: string): Promise<PythonEnvironment> {
    let files: string[] = [];
    try {
        files = (await FileScanner.findFiles({ cwd, patterns: MANIFESTS, ignore: IGNORE })).map(f => f.replace(/\\/g, '/'));
    } catch {
        files = [];
    }
    const manifests = files.filter(file => MANIFEST_NAME.test(file));
    const declared = new Set<string>();
    const declare = (distribution: string) => { for (const name of importNamesOf(distribution)) declared.add(name); };
    const read = new Set<string>();
    const readRequirements = (file: string) => {
        if (read.has(file)) return;
        read.add(file);
        for (const raw of (readText(cwd, file) ?? '').split('\n')) {
            const line = raw.replace(/\s+#.*$/, '').trim();
            const include = /^(?:-r|--requirement|-c|--constraint)\s*=?\s*(\S+)/.exec(line);
            if (include) {
                readRequirements(path.posix.normalize(path.posix.join(path.posix.dirname(file), include[1])));
                continue;
            }
            const egg = /#egg=([\w.-]+)/.exec(raw);
            if (egg) declare(egg[1]);
            const requirement = REQUIREMENT.exec(line);
            if (requirement && !line.startsWith('-')) declare(requirement[1]);
        }
    };
    for (const file of manifests) {
        const base = path.posix.basename(file);
        if (/\.txt$/.test(base)) readRequirements(file);
        else declareFrom(base, readText(cwd, file) ?? '', declare);
    }
    const manifestDirs = [...new Set(manifests.filter(file => PROJECT_MANIFEST.test(file)).map(file => {
        const dir = path.posix.dirname(file);
        // A requirements/ folder belongs to the project above it.
        return path.posix.basename(dir) === 'requirements' ? path.posix.dirname(dir) : dir;
    }))];
    const installed = new Set<string>();
    for (const dir of new Set(['.', ...manifestDirs])) {
        for (const venv of VENV_DIRS) for (const module of virtualenvModules(path.join(cwd, dir, venv))) installed.add(module);
    }
    return { manifestDirs, manifests, declared, installed };
}

const MANIFEST_NAME = /(^|\/)(pyproject\.toml|setup\.py|setup\.cfg|Pipfile|Pipfile\.lock|poetry\.lock|uv\.lock|pdm\.lock|[^/]*requirements[^/]*\.txt|constraints[^/]*\.txt|environment\.ya?ml|tox\.ini)$|(^|\/)requirements\/.+\.txt$/;

/** Names from one manifest or lockfile that is not a requirements file. */
function declareFrom(base: string, text: string, declare: (name: string) => void): void {
    if (base === 'Pipfile.lock') {
        try {
            const lock = JSON.parse(text) as Record<string, Record<string, unknown>>;
            for (const section of ['default', 'develop']) for (const name of Object.keys(lock[section] ?? {})) declare(name);
        } catch { /* not JSON: nothing declared */ }
        return;
    }
    if (/\.lock$/.test(base)) {
        for (const m of text.matchAll(/^name\s*=\s*["']([^"']+)["']/gm)) declare(m[1]);
        return;
    }
    if (/^environment\.ya?ml$/.test(base)) {
        for (const m of text.matchAll(/^\s*-\s*([A-Za-z0-9][\w.-]*)/gm)) declare(m[1]);
        return;
    }
    // pyproject.toml, setup.py, setup.cfg, Pipfile, tox.ini: every quoted string or line that reads as a requirement,
    // and every key of a dependency table (Poetry, Pipfile). A word that is not a requirement only widens the set.
    for (const m of text.matchAll(/["']([^"'\n]+)["']/g)) {
        const requirement = REQUIREMENT.exec(m[1].trim());
        if (requirement) declare(requirement[1]);
    }
    let table = '';
    for (const raw of text.split('\n')) {
        const line = raw.replace(/\s+#.*$/, '');
        const header = /^\s*\[([^\]]+)\]/.exec(line);
        if (header) { table = header[1].toLowerCase(); continue; }
        const key = /^\s*([A-Za-z0-9][\w.-]*)\s*=/.exec(line);
        if (key && /depend|packages|requires|deps/.test(table) && key[1] !== 'python') declare(key[1]);
        // setup.cfg and tox.ini list requirements one per indented line, or after `key =`.
        if (base === 'setup.cfg' || base === 'tox.ini') {
            const value = (/^\s+(\S.*)$/.exec(line)?.[1] ?? /=\s*(\S.*)$/.exec(line)?.[1] ?? '').trim();
            const requirement = REQUIREMENT.exec(value);
            if (requirement) declare(requirement[1]);
        }
    }
}

/** Top-level modules in a virtualenv's site-packages, lower case: folders, modules, extensions and what top_level.txt lists. */
function virtualenvModules(venv: string): string[] {
    const sites: string[] = [];
    try {
        for (const lib of ['lib', 'lib64']) {
            const libDir = path.join(venv, lib);
            if (!fs.existsSync(libDir)) continue;
            for (const python of fs.readdirSync(libDir)) if (/^python/.test(python)) sites.push(path.join(libDir, python, 'site-packages'));
        }
        sites.push(path.join(venv, 'Lib', 'site-packages'));
    } catch {
        return [];
    }
    const modules: string[] = [];
    for (const site of sites) {
        let entries: string[];
        try {
            entries = fs.readdirSync(site);
        } catch {
            continue;
        }
        for (const entry of entries) {
            if (/\.(dist|egg)-info$/.test(entry)) {
                const topLevel = readFile(path.join(site, entry, 'top_level.txt'));
                if (topLevel) modules.push(...topLevel.split('\n').map(line => line.trim()).filter(Boolean));
                modules.push(entry.replace(/-[^-]*\.(dist|egg)-info$/, ''));
                continue;
            }
            modules.push(entry.split('.')[0]);
        }
    }
    return modules.map(name => name.toLowerCase());
}

function readText(cwd: string, file: string): string | undefined {
    return readFile(path.join(cwd, file));
}

function readFile(file: string): string | undefined {
    try {
        if (fs.statSync(file).size > MAX_MANIFEST_BYTES) return undefined;
        return fs.readFileSync(file, 'utf8');
    } catch {
        return undefined;
    }
}

/** Whether a folder holding a Python manifest contains `file` (repository-relative). */
export function hasManifestFor(env: PythonEnvironment, file: string): boolean {
    return env.manifestDirs.some(dir => dir === '.' || file.startsWith(`${dir}/`));
}
