/**
 * Async & Error Safety Gate (Multi-Language)
 *
 * Detects unsafe async/promise/error patterns that AI code generators commonly produce.
 * Supports: JS/TS, Python, Go, Ruby, C#/.NET
 *
 */

import { Gate, GateContext } from './base.js';
import { Failure, Provenance } from '../types/index.js';
import { FileScanner } from '../utils/scanner.js';
import { Logger } from '../utils/logger.js';
import { codeColumns } from '../utils/code-mask.js';
import { LANG_EXTENSIONS, LANG_GLOBS, Lang } from './promise-safety-rules.js';
import { PromiseViolation, extractBraceBody, extractIndentedBody, ownPythonCode, isInsideTryBlock, isInsidePythonTry, isInsideRubyRescue, hasCatchAhead, hasStatusCheckAhead } from './promise-safety-helpers.js';
import fs from 'fs-extra';
import path from 'path';

export interface PromiseSafetyConfig {
    enabled?: boolean;
    check_unhandled_then?: boolean;
    check_unsafe_parse?: boolean;
    check_async_without_await?: boolean;
    check_unsafe_fetch?: boolean;
    ignore_patterns?: string[];
}

function detectLang(filePath: string): Lang {
    const ext = path.extname(filePath).toLowerCase();
    return LANG_EXTENSIONS[ext] || 'unknown';
}

/**
 * A test file, in any language: there an uncaught parse error is the test failing, which is what it should do, so an
 * unguarded parse is no finding. Every other check of this gate still runs on tests.
 */
function isTestPath(file: string): boolean {
    const f = file.replace(/\\/g, '/');
    return /(^|\/)(tests?|__tests__|spec)\//.test(f) || /\.(test|spec)\.[^/]+$/.test(f) || /(^|\/)test_[^/]+\.py$/.test(f)
        || /_test\.(py|go)$/.test(f) || /(^|\/)conftest\.py$/.test(f) || /_spec\.rb$/.test(f) || /Tests?\.cs$/.test(f);
}

export class PromiseSafetyGate extends Gate {
    private config: Required<Omit<PromiseSafetyConfig, 'ignore_patterns'>> & { ignore_patterns: string[] };

    constructor(config: PromiseSafetyConfig = {}) {
        super('promise-safety', 'Async & Error Safety');
        this.config = {
            enabled: config.enabled ?? true,
            check_unhandled_then: config.check_unhandled_then ?? true,
            check_unsafe_parse: config.check_unsafe_parse ?? false,
            check_async_without_await: config.check_async_without_await ?? true,
            check_unsafe_fetch: config.check_unsafe_fetch ?? true,
            ignore_patterns: config.ignore_patterns ?? [],
        };
    }

    protected get provenance(): Provenance { return 'ai-drift'; }

    async run(context: GateContext): Promise<Failure[]> {
        if (!this.config.enabled) return [];

        const violations: PromiseViolation[] = [];
        const allPatterns = Object.values(LANG_GLOBS).flat();
        const scanPatterns = context.patterns || allPatterns;
        const files = await FileScanner.findFiles({
            cwd: context.cwd,
            patterns: scanPatterns,
            ignore: [...(context.ignore || []), '**/node_modules/**', '**/dist/**', '**/build/**',
                     '**/*.test.*', '**/*.spec.*', '**/vendor/**', '**/__pycache__/**',
                     '**/bin/Debug/**', '**/bin/Release/**', '**/obj/**', '**/venv/**', '**/.venv/**'],
        });

        Logger.info(`Async Safety: Scanning ${files.length} files across all languages`);

        const CONCURRENCY = 16;
        const filteredFiles = files.filter(file =>
            !this.config.ignore_patterns.some(p => new RegExp(p).test(file)) &&
            !this.shouldSkipFile(file) &&
            detectLang(file) !== 'unknown'
        );
        for (let i = 0; i < filteredFiles.length; i += CONCURRENCY) {
            const batch = filteredFiles.slice(i, i + CONCURRENCY);
            await Promise.allSettled(batch.map(async (file) => {
                const lang = detectLang(file);
                const fullPath = path.join(context.cwd, file);
                const content = await fs.readFile(fullPath, 'utf-8');
                const lines = content.split('\n');
                this.scanFile(lang, lines, content, file, violations);
            }));
        }

        return this.buildFailures(violations);
    }

    private scanFile(lang: Lang, lines: string[], content: string, file: string, violations: PromiseViolation[]) {
        switch (lang) {
            case 'js': return this.scanJS(lines, content, file, violations);
            case 'python': return this.scanPython(lines, content, file, violations);
            case 'go': return this.scanGo(lines, content, file, violations);
            case 'ruby': return this.scanRuby(lines, content, file, violations);
            case 'csharp': return this.scanCSharp(lines, content, file, violations);
        }
    }

    private scanJS(lines: string[], content: string, file: string, violations: PromiseViolation[]) {
        if (this.config.check_unhandled_then) this.detectUnhandledThen(lines, file, violations);
        if (this.config.check_unsafe_parse && !isTestPath(file)) this.detectUnsafeParseJS(lines, file, violations);
        if (this.config.check_async_without_await) this.detectAsyncWithoutAwaitJS(content, file, violations);
        if (this.config.check_unsafe_fetch) this.detectUnsafeFetchJS(lines, file, violations);
    }

    private detectUnhandledThen(lines: string[], file: string, violations: PromiseViolation[]) {
        for (let i = 0; i < lines.length; i++) {
            const line = this.sanitizeLine(lines[i]);
            if (!/\.then\s*\(/.test(line)) continue;
            let hasCatch = false;
            // Scan ahead until we hit a statement boundary (no arbitrary limit).
            // A "statement boundary" is a new declaration, function, class, or blank line after content.
            let braceDepth = 0;
            for (let j = i; j < lines.length; j++) {
                const lookahead = this.sanitizeLine(lines[j]);
                // Track brace depth to stay within the same scope
                for (const ch of lookahead) {
                    if (ch === '{') braceDepth++;
                    if (ch === '}') braceDepth--;
                }
                if (/\.catch\s*\(/.test(lookahead)) { hasCatch = true; break; }
                // Also count .then().then().catch() chains — the catch at the end covers all
                if (j > i && braceDepth < 0) break; // Exited enclosing scope
                // A statement keyword ends the chain only at the chain's own depth; inside the
                // .then callback's body (depth > 0) `if`/`return` belong to the callback.
                if (j > i && braceDepth <= 0 && /^(?:const|let|var|function|class|export|import|if|for|while|return)\b/.test(lookahead.trim())) break;
            }
            if (!hasCatch && !isInsideTryBlock(lines, i) && !/(?:const|let|var)\s+\w+\s*=/.test(line)) {
                violations.push({ file, line: i + 1, type: 'unhandled-then', code: line.trim().substring(0, 80), reason: `.then() chain without .catch() — unhandled promise rejection` });
            }
        }
    }

    private detectUnsafeParseJS(lines: string[], file: string, violations: PromiseViolation[]) {
        for (let i = 0; i < lines.length; i++) {
            const line = this.sanitizeLine(lines[i]);
            if (/JSON\.parse\s*\(/.test(line) && !isInsideTryBlock(lines, i)) {
                violations.push({ file, line: i + 1, type: 'unsafe-parse', code: line.trim().substring(0, 80), reason: `JSON.parse() without try/catch — crashes on malformed input` });
            }
        }
    }

    private detectAsyncWithoutAwaitJS(content: string, file: string, violations: PromiseViolation[]) {
        const patterns = [/async\s+function\s+(\w+)\s*\([^)]*\)\s*\{/g, /(?:const|let|var)\s+(\w+)\s*=\s*async\s+(?:\([^)]*\)|[a-zA-Z_$]\w*)\s*=>\s*\{/g];
        for (const pattern of patterns) {
            pattern.lastIndex = 0;
            let match;
            while ((match = pattern.exec(content)) !== null) {
                const funcName = match[1];
                const body = extractBraceBody(content, match.index + match[0].length);
                if (body && !/\bawait\b/.test(body) && body.trim().split('\n').length > 2) {
                    const lineNum = content.substring(0, match.index).split('\n').length;
                    violations.push({ file, line: lineNum, type: 'async-no-await', code: `async ${funcName}()`, reason: `async function never uses await — unnecessary async or missing await` });
                }
            }
        }
    }

    private detectUnsafeFetchJS(lines: string[], file: string, violations: PromiseViolation[]) {
        for (let i = 0; i < lines.length; i++) {
            const line = this.sanitizeLine(lines[i]);
            if (!/\bfetch\s*\(/.test(line) && !/\baxios\.\w+\s*\(/.test(line)) continue;
            if (isInsideTryBlock(lines, i) || hasCatchAhead(lines, i) || hasStatusCheckAhead(lines, i)) continue;
            violations.push({ file, line: i + 1, type: 'unsafe-fetch', code: line.trim().substring(0, 80), reason: `HTTP call without error handling` });
        }
    }

    private scanPython(lines: string[], content: string, file: string, violations: PromiseViolation[]) {
        if (this.config.check_unsafe_parse && !isTestPath(file)) this.detectUnsafeParsePython(lines, file, violations);
        if (this.config.check_async_without_await) this.detectAsyncWithoutAwaitPython(content, file, violations);
        if (this.config.check_unsafe_fetch) this.detectUnsafeFetchPython(lines, file, violations);
        this.detectBareExceptPython(lines, file, violations);
    }

    private detectUnsafeParsePython(lines: string[], file: string, violations: PromiseViolation[]) {
        for (let i = 0; i < lines.length; i++) {
            if (/json\.loads?\s*\(/.test(lines[i]) && !isInsidePythonTry(lines, i)) {
                violations.push({ file, line: i + 1, type: 'unsafe-parse', code: lines[i].trim().substring(0, 80), reason: `json.loads() without try/except` });
            }
        }
    }

    private detectAsyncWithoutAwaitPython(content: string, file: string, violations: PromiseViolation[]) {
        const pattern = /async\s+def\s+(\w+)\s*\([^)]*\)\s*(?:->[^:]+)?:/g;
        let match;
        while ((match = pattern.exec(content)) !== null) {
            const funcName = match[1];
            const body = extractIndentedBody(content, match.index + match[0].length);
            // `async for` and `async with` await too (an async generator reading another one awaits nothing else).
            if (body && !/\bawait\b|\basync\s+(?:for|with)\b/.test(ownPythonCode(body)) && body.trim().split('\n').length > 2) {
                // Check for framework decorators that require async def without await.
                // FastAPI, Starlette, Django, pytest, and other frameworks use async handlers
                // that legitimately don't need await (e.g. exception handlers, simple endpoints).
                const linesBefore = content.substring(0, match.index);
                const precedingLines = linesBefore.split('\n');

                let hasFrameworkDecorator = false;
                // Walk backwards to find decorators (immediately preceding lines starting with @)
                for (let j = precedingLines.length - 1; j >= 0 && j >= precedingLines.length - 5; j--) {
                    const trimmedLine = precedingLines[j].trim();
                    if (!trimmedLine || trimmedLine.startsWith('#')) continue;
                    if (!trimmedLine.startsWith('@')) break; // Non-decorator, non-empty line — stop

                    // FastAPI/Starlette: @app.*, @router.*, @exception_handler
                    if (/^@(?:app|router)\.\w+/.test(trimmedLine)) { hasFrameworkDecorator = true; break; }
                    // pytest: @pytest.fixture, @pytest.mark.asyncio
                    if (/^@pytest\.\w+/.test(trimmedLine)) { hasFrameworkDecorator = true; break; }
                    // Django: @api_view, @action, @admin.*
                    if (/^@(?:api_view|action|admin\.)/.test(trimmedLine)) { hasFrameworkDecorator = true; break; }
                    // Generic: @override, @abstractmethod, @staticmethod, @classmethod, @property
                    if (/^@(?:override|abstractmethod|staticmethod|classmethod|property)\b/.test(trimmedLine)) { hasFrameworkDecorator = true; break; }
                    // Any decorator with 'handler', 'endpoint', 'route', 'hook', 'middleware', 'listener' in name
                    if (/^@\w*(?:handler|endpoint|route|hook|middleware|listener|callback|event)/i.test(trimmedLine)) { hasFrameworkDecorator = true; break; }
                }

                if (hasFrameworkDecorator) continue;

                const lineNum = content.substring(0, match.index).split('\n').length;
                violations.push({ file, line: lineNum, type: 'async-no-await', code: `async def ${funcName}()`, reason: `async def never uses await` });
            }
        }
    }

    private detectUnsafeFetchPython(lines: string[], file: string, violations: PromiseViolation[]) {
        const httpPatterns = /\b(?:requests|httpx|aiohttp|urllib)\.(?:get|post|ClientSession|urlopen)\s*\(/g;
        for (let i = 0; i < lines.length; i++) {
            // A call written inside a string (test data, a message) is not a call. Only a line the pattern matches is masked:
            // masking every line made this check four times slower. A call inside an f-string's braces reads as string
            // here and is missed.
            const matches = [...lines[i].matchAll(httpPatterns)];
            if (matches.length === 0) continue;
            const code = codeColumns(lines[i], 'py');
            if (!matches.some(m => code(m.index!)) || isInsidePythonTry(lines, i)) continue;
            let hasCheck = false;
            for (let j = i; j < Math.min(i + 50, lines.length); j++) {
                if (/raise_for_status|status_code/.test(lines[j])) { hasCheck = true; break; }
            }
            if (!hasCheck) {
                violations.push({ file, line: i + 1, type: 'unsafe-fetch', code: lines[i].trim().substring(0, 80), reason: `HTTP call without error handling` });
            }
        }
    }

    private detectBareExceptPython(lines: string[], file: string, violations: PromiseViolation[]) {
        for (let i = 0; i < lines.length; i++) {
            const trimmed = lines[i].trim();
            if (/^except\s*:/.test(trimmed) || /^except\s+Exception\s*:/.test(trimmed)) {
                const nextLine = i + 1 < lines.length ? lines[i + 1].trim() : '';
                if (nextLine === 'pass' || nextLine === '...') {
                    violations.push({ file, line: i + 1, type: 'bare-except', code: trimmed, reason: `Bare except with pass — silently swallows errors` });
                }
            }
        }
    }

    private scanGo(lines: string[], content: string, file: string, violations: PromiseViolation[]) {
        if (this.config.check_unsafe_parse && !isTestPath(file)) this.detectUnsafeParseGo(lines, file, violations);
        if (this.config.check_unsafe_fetch) this.detectUnsafeFetchGo(lines, file, violations);
        this.detectIgnoredErrorsGo(lines, file, violations);
    }

    private detectUnsafeParseGo(lines: string[], file: string, violations: PromiseViolation[]) {
        for (let i = 0; i < lines.length; i++) {
            if (/json\.(?:Unmarshal|NewDecoder)/.test(lines[i]) && (/\b_\s*(?:=|:=)/.test(lines[i]) || !/\berr\b/.test(lines[i]))) {
                violations.push({ file, line: i + 1, type: 'unsafe-parse', code: lines[i].trim().substring(0, 80), reason: `JSON decode with ignored error` });
            }
        }
    }

    private detectUnsafeFetchGo(lines: string[], file: string, violations: PromiseViolation[]) {
        for (let i = 0; i < lines.length; i++) {
            if (/http\.(?:Get|Post|Do|Head)\s*\(/.test(lines[i]) && (/\b_\s*(?:=|:=)/.test(lines[i]) || !/\berr\b/.test(lines[i]))) {
                violations.push({ file, line: i + 1, type: 'unsafe-fetch', code: lines[i].trim().substring(0, 80), reason: `HTTP call with ignored error` });
            }
        }
    }

    private detectIgnoredErrorsGo(lines: string[], file: string, violations: PromiseViolation[]) {
        // Functions where ignoring the error is idiomatic/safe in Go:
        // - json.Marshal/MarshalIndent on simple types (cannot fail on []string, map[string]string, etc.)
        // - fmt.Sprintf/Fprintf/Fprint (format functions almost never fail)
        // - strconv.Itoa (infallible)
        // - strings.* functions (pure string operations)
        const safeToIgnorePatterns = [
            /\bjson\.Marshal\s*\(/,          // json.Marshal on simple types
            /\bjson\.MarshalIndent\s*\(/,    // json.MarshalIndent on simple types
            /\bfmt\.(?:Sprintf|Fprintf|Fprint|Sprint|Sprintln|Fprintln)\s*\(/,
            /\bstrconv\.(?:Itoa|FormatBool|FormatInt|FormatUint|FormatFloat)\s*\(/,
            /\bstrings\.(?:Join|Replace|ToLower|ToUpper|TrimSpace|Trim|Split)\s*\(/,
            /\bbytes\.(?:Join|Replace)\s*\(/,
        ];

        for (let i = 0; i < lines.length; i++) {
            const match = lines[i].match(/(\w+)\s*,\s*_\s*(?::=|=)\s*(\w+)\./);
            if (match && /\b(?:os|io|ioutil|bufio|sql|net|http|json|xml|yaml|strconv)\./.test(lines[i].trim())) {
                // Check if this is an infallible operation where _ is idiomatic
                const isSafeToIgnore = safeToIgnorePatterns.some(p => p.test(lines[i]));
                if (isSafeToIgnore) continue;

                violations.push({ file, line: i + 1, type: 'ignored-error', code: lines[i].trim().substring(0, 80), reason: `Error return ignored with _` });
            }
        }
    }

    private scanRuby(lines: string[], content: string, file: string, violations: PromiseViolation[]) {
        if (this.config.check_unsafe_parse && !isTestPath(file)) this.detectUnsafeParseRuby(lines, file, violations);
        if (this.config.check_unsafe_fetch) this.detectUnsafeFetchRuby(lines, file, violations);
    }

    private detectUnsafeParseRuby(lines: string[], file: string, violations: PromiseViolation[]) {
        for (let i = 0; i < lines.length; i++) {
            if (/JSON\.parse\s*\(/.test(lines[i]) && !isInsideRubyRescue(lines, i)) {
                violations.push({ file, line: i + 1, type: 'unsafe-parse', code: lines[i].trim().substring(0, 80), reason: `JSON.parse without begin/rescue` });
            }
        }
    }

    private detectUnsafeFetchRuby(lines: string[], file: string, violations: PromiseViolation[]) {
        for (let i = 0; i < lines.length; i++) {
            if (/(?:Net::HTTP|HTTParty|Faraday)\.(?:get|post|start)\s*\(/.test(lines[i]) && !isInsideRubyRescue(lines, i)) {
                violations.push({ file, line: i + 1, type: 'unsafe-fetch', code: lines[i].trim().substring(0, 80), reason: `HTTP call without begin/rescue` });
            }
        }
    }

    private scanCSharp(lines: string[], content: string, file: string, violations: PromiseViolation[]) {
        if (this.config.check_unsafe_parse && !isTestPath(file)) this.detectUnsafeParseCSharp(lines, file, violations);
        if (this.config.check_unsafe_fetch) this.detectUnsafeFetchCSharp(lines, file, violations);
        if (this.config.check_async_without_await) this.detectAsyncWithoutAwaitCSharp(content, file, violations);
        this.detectDeadlockRiskCSharp(lines, file, violations);
    }

    private detectUnsafeParseCSharp(lines: string[], file: string, violations: PromiseViolation[]) {
        for (let i = 0; i < lines.length; i++) {
            if (/JsonSerializer|JsonConvert|JObject/.test(lines[i]) && !isInsideTryBlock(lines, i)) {
                violations.push({ file, line: i + 1, type: 'unsafe-parse', code: lines[i].trim().substring(0, 80), reason: `JSON deserialization without try/catch` });
            }
        }
    }

    private detectUnsafeFetchCSharp(lines: string[], file: string, violations: PromiseViolation[]) {
        for (let i = 0; i < lines.length; i++) {
            if (/\.(?:GetAsync|PostAsync|SendAsync)\s*\(/.test(lines[i]) && !isInsideTryBlock(lines, i)) {
                let hasCheck = false;
                for (let j = i; j < Math.min(i + 50, lines.length); j++) {
                    if (/EnsureSuccess|IsSuccessStatusCode|StatusCode/.test(lines[j])) { hasCheck = true; break; }
                }
                if (!hasCheck) {
                    violations.push({ file, line: i + 1, type: 'unsafe-fetch', code: lines[i].trim().substring(0, 80), reason: `HTTP call without error handling` });
                }
            }
        }
    }

    private detectAsyncWithoutAwaitCSharp(content: string, file: string, violations: PromiseViolation[]) {
        const pattern = /async\s+Task(?:<[^>]+>)?\s+(\w+)\s*\([^)]*\)\s*\{/g;
        let match;
        while ((match = pattern.exec(content)) !== null) {
            const funcName = match[1];
            const body = extractBraceBody(content, match.index + match[0].length);
            if (body && !/\bawait\b/.test(body) && body.trim().split('\n').length > 2) {
                const lineNum = content.substring(0, match.index).split('\n').length;
                violations.push({ file, line: lineNum, type: 'async-no-await', code: `async Task ${funcName}()`, reason: `async method never uses await` });
            }
        }
    }

    private detectDeadlockRiskCSharp(lines: string[], file: string, violations: PromiseViolation[]) {
        for (let i = 0; i < lines.length; i++) {
            if (/\.Result\b|\.Wait\(\)|\.GetAwaiter\(\)\.GetResult\(\)/.test(lines[i])) {
                violations.push({ file, line: i + 1, type: 'deadlock-risk', code: lines[i].trim().substring(0, 80), reason: `.Result/.Wait() on async task — deadlock risk` });
            }
        }
    }

    private buildFailures(violations: PromiseViolation[]): Failure[] {
        const byFile = new Map<string, PromiseViolation[]>();
        for (const v of violations) {
            const existing = byFile.get(v.file) || [];
            existing.push(v);
            byFile.set(v.file, existing);
        }

        const failures: Failure[] = [];
        for (const [file, fileViolations] of byFile) {
            const details = fileViolations.map(v => `  L${v.line}: [${v.type}] ${v.reason}`).join('\n');
            const hasHighSev = fileViolations.some(v => v.type !== 'async-no-await');
            const severity = hasHighSev ? 'high' : 'medium';
            failures.push({ ...this.createFailure(
                `Unsafe async/error patterns in ${file}:\n${details}`,
                [file],
                `Review and fix async/error handling patterns.`,
                'Async & Error Safety Violation',
                fileViolations[0].line,
                undefined,
                severity as any
            ), lines: fileViolations.map(item => item.line) });
        }
        return failures;
    }

    private shouldSkipFile(file: string): boolean {
        const normalized = file.replace(/\\/g, '/');
        return (
            normalized.includes('/examples/') ||
            /\/commands\/demo(?:-|\/)/.test(`/${normalized}`) ||
            /\/gates\/(?:promise-safety|deprecated-apis-rules(?:-node|-lang)?)\.ts$/i.test(normalized) ||
            // Skip conftest.py (pytest fixtures, not application code)
            /(?:^|\/)conftest\.py$/i.test(normalized)
        );
    }

    private sanitizeLine(line: string): string {
        // Remove obvious comments and quoted literals to avoid matching detector text/examples.
        const withoutBlockTail = line.replace(/\/\*.*?\*\//g, '');
        const withoutSingleComments = withoutBlockTail.replace(/\/\/.*$/, '');
        const withoutQuoted = withoutSingleComments
            .replace(/'(?:\\.|[^'\\])*'/g, "''")
            .replace(/"(?:\\.|[^"\\])*"/g, '""')
            .replace(/`(?:\\.|[^`\\])*`/g, '``');
        return withoutQuoted;
    }
}
