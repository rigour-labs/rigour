/**
 * Lightweight per-file checker for hook integration.
 *
 * Runs a fast subset of Rigour gates on individual files,
 * designed to complete in <200ms for real-time hook feedback.
 *
 * Used by all tool-specific hooks (Claude, Cursor, Cline, Windsurf).
 *
 */

import { spawnSync } from 'child_process';
import fs from 'fs-extra';
import path from 'path';
import type { Config } from '../types/index.js';
import { loadCountedConfig } from '../person/counted-config.js';
import { HallucinatedImportsGate } from '../gates/hallucinated-imports/index.js';
import type { HookCheckerResult } from './types.js';
import { scanInputForCredentials } from './input-validator.js';
import { evaluateWriteScope, loadAgentScopesFromDisk, normalizeRelPath } from '../firewall/scope-enforcement.js';
import { claimNotices, operatorLocks } from '../firewall/scope-claims.js';
import { lazyDatabases, type Databases, type WriteJudgement } from '../gates/write-contract/index.js';
import type { Sources } from '../gates/write-contract/sources.js';
import { editDownstream, editFindings, editSources, writeInfo } from './write-downstream.js';
import { changedLines } from './changed-lines.js';
import { inLocalState } from '../utils/local-state.js';
import { inRepositoryState } from '../utils/repository-state.js';
import { editBreaks } from '../rules/rule-check.js';
import { isTestFile } from '../review/test-files.js';

/**
 * What the checks read a file with: the write contract's databases and sources (`judged` collects its judgement of
 * the file, when it is wanted), and the file's imports that resolve to nothing, found before the write contract's
 * time budget starts so that the import check never spends it.
 */
interface WriteContext { databases: Databases; sources: Sources; judged?: WriteJudgement[]; imports: FailureEntry[] }

type FailureEntry = HookCheckerResult['failures'][number];

export interface CheckerOptions {
    cwd: string;
    files: string[];
    timeout_ms?: number;
    block_on_failure?: boolean;
    /** The writing agent's id, where the host gives one: required where an operator locked the scopes (firewall/scope-claims.ts). */
    agentId?: string;
    /** The agent's session, so an agent's own claim is never held against it. */
    session?: string;
    /** How long the write contract may follow rows beyond the edited file, per edit (ms); 300 by default. */
    write_budget_ms?: number;
    /**
     * Only the checks that need nothing but the files (protected paths, memory and skills governance, and the security patterns: credentials and
     * command injection), with the same verdict as a full run; nothing else read or kept. For a repository of another
     * profile than the one applied, whose state is not this run's (the edit hook, hooks-check-repos.ts).
     */
    stateless?: boolean;
}

const JS_TS_PATTERN = /\.(ts|tsx|js|jsx|mts|mjs)$/;

/**
 * Check if a file matches any ignore pattern from rigour.yml.
 */
function isIgnored(relPath: string, patterns: string[]): boolean {
    const normalized = relPath.replace(/\\/g, '/');
    return patterns.some(pattern => {
        const clean = pattern.replace(/\\/g, '/');
        if (normalized === clean) return true;
        // Glob: foo/** matches foo/bar/baz
        const prefix = clean.replace('/**', '').replace('/*', '');
        if (prefix !== clean) {
            return normalized.startsWith(prefix + '/') || normalized === prefix;
        }
        return false;
    });
}

/**
 * Resolve a file path to absolute, read its content, and return metadata.
 */
async function resolveFile(filePath: string, cwd: string): Promise<{ absPath: string; relPath: string; content: string } | null> {
    const absPath = path.isAbsolute(filePath) ? filePath : path.join(cwd, filePath);
    if (!(await fs.pathExists(absPath))) {
        return null;
    }
    const content = await fs.readFile(absPath, 'utf-8');
    const relPath = path.relative(cwd, absPath).split(path.sep).join('/'); // as git and every other finding names it
    return { absPath, relPath, content };
}

/**
 * Run all fast gates on a single file's content.
 */
async function checkFile(content: string, relPath: string, cwd: string, config: Config, writes: WriteContext): Promise<FailureEntry[]> {
    const failures: FailureEntry[] = [];

    // Memory & Skills Governance — block writes to agent-native memory paths
    checkGovernance(content, relPath, config, failures);

    return [...failures, ...await checkContent(content, relPath, cwd, config, writes)];
}

/** The gates that judge what the file holds rather than the write itself: run on the file before the change too. */
async function checkContent(content: string, relPath: string, cwd: string, config: Config, writes: WriteContext): Promise<FailureEntry[]> {
    const failures: FailureEntry[] = [];
    const lines = content.split('\n');

    // Gate 1: File size
    const maxLines = config.gates.max_file_lines ?? 500;
    if (lines.length > maxLines) {
        failures.push({
            gate: 'file-size',
            file: relPath,
            message: `File has ${lines.length} lines (max: ${maxLines})`,
            severity: 'medium',
        });
    }

    const isJsTs = JS_TS_PATTERN.test(relPath);

    // Gate 2: Hallucinated imports (JS/TS only), found before (importFailures)
    if (isJsTs) failures.push(...writes.imports);

    // Gate 3: Promise safety (JS/TS only)
    if (isJsTs) {
        checkPromiseSafety(lines, relPath, failures);
    }

    // Gate 4: Security patterns (all languages)
    checkSecurityPatterns(lines, relPath, failures);

    // Gate 5: Writes the database will reject, judged against the repository's migrations
    if (config.gates.write_contract?.enabled !== false) {
        const judged = await editFindings(relPath, content, writes.databases, writes.sources);
        for (const f of judged.findings) failures.push({ gate: 'write-contract', file: relPath, message: f.message, severity: 'high', line: f.line });
        writes.judged?.push(judged);
    }

    return failures;
}

/**
 * Run fast gates on a set of files.
 * Returns structured JSON for hook consumers.
 */
export async function runHookChecker(options: CheckerOptions): Promise<HookCheckerResult> {
    const start = Date.now();
    const { cwd, files, timeout_ms = 5000, agentId, write_budget_ms } = options;
    const failures: FailureEntry[] = [];
    const notes: FailureEntry[] = [];
    const info: string[] = [];
    let timedOut = false;

    try {
        const { config } = loadCountedConfig(cwd);
        const deadline = start + timeout_ms;

        const ignorePatterns = config.ignore ?? [];
        const databases = lazyDatabases(cwd, config.gates.write_contract?.migrations ?? [], ignorePatterns);
        const agentScopes = await loadAgentScopesFromDisk(cwd);
        const locked = operatorLocks(cwd, agentScopes);
        if (agentScopes.length && !locked && !options.stateless) {
            notes.push(...claimNotices(cwd, files.map(file => normalizeRelPath(cwd, file)), { agentId, session: options.session }).map(n => ({ gate: 'agent-scope', severity: 'low' as const, ...n })));
        }
        // Reads the checkout's manifests once for the run.
        const importGate = new HallucinatedImportsGate(config.gates.hallucinated_imports);

        for (const filePath of files) {
            if (Date.now() > deadline) {
                timedOut = true;
                break;
            }

            const relPath = normalizeRelPath(cwd, filePath);
            // Before scan exclusions: .rigour/ and the local state in the git directory remain protected by the hook.
            if (isRigourState(relPath) || inLocalState(cwd, filePath) || inRepositoryState(cwd, filePath)) {
                failures.push(rigourStateFailure(relPath));
                continue;
            }

            const scope = evaluateWriteScope(cwd, relPath, locked ? agentScopes : [], agentId);
            // A denied grant stays denied for ignored or removed files.
            if (scope.ruleId === 'scope.operator-grant-required') {
                failures.push({ gate: 'agent-scope', file: relPath, message: scope.reason, severity: 'critical' });
                continue;
            }

            const resolved = await resolveFile(filePath, cwd);
            if (!resolved || isIgnored(resolved.relPath, ignorePatterns)) continue;
            if (scope.decision !== 'allow') {
                failures.push({ gate: 'agent-scope', file: resolved.relPath, message: scope.reason, severity: 'critical' });
                continue;
            }
            if (scope.ruleId !== 'scope.operator-grant') checkProtectedPaths(resolved.relPath, config, failures);

            const judged: WriteJudgement[] = [];
            const before = committedContent(cwd, resolved.relPath);
            if (options.stateless) {
                const split = splitIntroduced(statelessChecks(resolved.content, resolved.relPath, config, true), before === undefined ? [] : statelessChecks(before, resolved.relPath, config, false), resolved.content, before ?? '', config);
                failures.push(...split.blocks);
                notes.push(...split.notes);
                continue;
            }
            const imports = await importFailures(resolved.content, resolved.relPath, cwd, importGate);
            const beforeImports = before === undefined ? [] : await importFailures(before, resolved.relPath, cwd, importGate);
            // One sources for the edit: one time budget, and git read once, for the file as edited and as committed.
            const sources = editSources(cwd, resolved.relPath, write_budget_ms);
            const fileFailures = await checkFile(resolved.content, resolved.relPath, cwd, config, { databases, sources, judged, imports });
            const beforeFailures = before === undefined ? undefined : await checkContent(before, resolved.relPath, cwd, config, { databases, sources, imports: beforeImports });
            // Writes elsewhere this edit feeds: notes at the edit, whether or not the team blocks on the write contract.
            const fed = config.gates.write_contract?.enabled !== false ? await editDownstream(resolved.relPath, resolved.content, sources, databases) : undefined;
            if (fed) judged.push(fed);
            notes.push(...(fed?.findings ?? []).map(f => ({ gate: 'write-contract', file: f.file, message: f.message, severity: 'high', line: f.line })));
            info.push(...writeInfo(judged, before === undefined ? undefined : changedLines(before, resolved.content)));
            const split = before === undefined || beforeFailures === undefined
                ? { blocks: fileFailures, notes: [] }
                : splitIntroduced(fileFailures, beforeFailures, resolved.content, before, config);
            // A file's length is a team's preference, and a write contract finding a warning until the team opts in:
            // each blocks only with its gate's `block`, else it is a note.
            // An import the check could not judge (low severity) is a note.
            const blocks = (f: FailureEntry) => (f.gate === 'file-size' ? !!config.gates.file_size?.block
                : f.gate === 'write-contract' ? !!config.gates.write_contract?.block
                    : f.gate === 'hallucinated-imports' ? f.severity !== 'low' : true);
            failures.push(...split.blocks.filter(blocks));
            notes.push(...split.blocks.filter(f => !blocks(f)), ...split.notes);
            // The team's written rules that ban something by name: said at the edit, while the line is one line old.
            for (const f of editBreaks(cwd, config, normalizeRelPath(cwd, filePath).split(path.sep).join('/'), before ?? '', resolved.content)) {
                (f.stops ? failures : notes).push({ gate: 'team-rule', file: resolved.relPath, message: f.message, severity: 'high', line: f.line });
            }
        }

        if (timedOut) {
            failures.push({
                gate: 'hook-timeout',
                file: '',
                message: `Hook checker exceeded ${timeout_ms}ms before all files were scanned (fail-closed)`,
                severity: 'critical',
            });
        }

        return {
            status: failures.length > 0 ? 'fail' : 'pass',
            failures,
            ...(notes.length ? { notes } : {}),
            // Writes the check saw and could not judge: said in one line, never a block or a failure.
            ...(info.length ? { info } : {}),
            duration_ms: Date.now() - start,
        };

    } catch (error: unknown) {
        const msg = error instanceof Error ? error.message : String(error);
        return {
            status: 'error',
            failures: [{
                gate: 'hook-checker',
                file: '',
                message: `Hook checker error: ${msg}`,
                severity: 'medium',
            }],
            duration_ms: Date.now() - start,
        };
    }
}

/** The file as last committed (HEAD), or undefined when it is new, outside git, or git cannot say: then every finding is the change's. */
function committedContent(cwd: string, relPath: string): string | undefined {
    const result = spawnSync('git', ['show', `HEAD:./${relPath.split(path.sep).join('/')}`], { cwd, encoding: 'utf8', timeout: 2000, maxBuffer: 32 * 1024 * 1024 });
    return result.status === 0 ? result.stdout : undefined;
}

/**
 * What this change did to the file, against what it already had at HEAD. A finding the file already had (the same
 * check and message, as many times as before) is a note, never a block. A file-size finding is the change's only when
 * the change crosses the limit; growing a file already over it is a note, and shrinking one is no finding at all.
 */
function splitIntroduced(after: FailureEntry[], before: FailureEntry[], afterContent: string, beforeContent: string, config: Config): { blocks: FailureEntry[]; notes: FailureEntry[] } {
    const key = (f: FailureEntry) => (f.gate === 'file-size' ? f.gate : `${f.gate}\u0000${f.message}`);
    const already = new Map<string, number>();
    for (const f of before) already.set(key(f), (already.get(key(f)) ?? 0) + 1);
    const blocks: FailureEntry[] = [];
    const notes: FailureEntry[] = [];
    for (const f of after) {
        const left = already.get(key(f)) ?? 0;
        if (left === 0) {
            blocks.push(f);
            continue;
        }
        already.set(key(f), left - 1);
        if (f.gate !== 'file-size') {
            notes.push(f);
            continue;
        }
        const [was, now] = [beforeContent.split('\n').length, afterContent.split('\n').length];
        if (now > was) notes.push({ ...f, message: `File grew from ${was} to ${now} lines (max: ${config.gates.max_file_lines ?? 500}); it was over the limit before this change` });
    }
    return { blocks, notes };
}

/**
 * Imports that resolve to nothing, checked as the review's hallucinated-imports gate checks them (its JS/TS resolver):
 * a relative file (with a bundler query or hash left off, a file of any kind, a new one included), a path alias, and a
 * bare package, which must be a built-in, declared in the nearest package.json or the workspace root, a workspace
 * package, or installed. A module with a scheme (`node:fs`, `cloudflare:sockets`, `virtual:x`) is the runtime's. An
 * import the check could not judge (into build output not built here, an unread tsconfig) is low severity: a note.
 * Nothing is fetched.
 */
async function importFailures(content: string, relPath: string, cwd: string, gate: HallucinatedImportsGate): Promise<FailureEntry[]> {
    if (!JS_TS_PATTERN.test(relPath)) return [];
    return (await gate.checkEditedFile(cwd, relPath.split(path.sep).join('/'), content)).map(found => ({
        gate: 'hallucinated-imports',
        file: relPath,
        message: found.uncertain
            ? `Import '${found.importPath}' could not be checked: ${found.uncertainWhy ?? found.reason}`
            : found.type === 'relative'
                ? `Import '${found.importPath}' does not resolve to an existing file`
                : `Import '${found.importPath}' does not resolve: ${found.reason}`,
        severity: found.uncertain ? 'low' : 'high',
        line: found.line,
    }));
}

/**
 * Check for common async/promise safety issues.
 */
function checkPromiseSafety(
    lines: string[],
    relPath: string,
    failures: FailureEntry[]
): void {
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        checkUnsafeJsonParse(line, lines, i, relPath, failures);
        checkUnhandledFetch(line, lines, i, relPath, failures);
    }
}

/** Not in a test: there an uncaught parse error is the test failing, which is what it should do (as in gates/promise-safety.ts). */
function checkUnsafeJsonParse(
    line: string, lines: string[], i: number, relPath: string, failures: FailureEntry[]
): void {
    if (!/JSON\.parse\s*\(/.test(line) || isTestFile(relPath)) {
        return;
    }
    const contextStart = Math.max(0, i - 5);
    const context = lines.slice(contextStart, i + 1).join('\n');
    if (!/try\s*\{/.test(context)) {
        failures.push({
            gate: 'promise-safety',
            file: relPath,
            message: 'JSON.parse() without try/catch — crashes on malformed input',
            severity: 'medium',
            line: i + 1,
        });
    }
}

function checkUnhandledFetch(
    line: string, lines: string[], i: number, relPath: string, failures: FailureEntry[]
): void {
    if (!/\bfetch\s*\(/.test(line) || /\.catch\b/.test(line) || /await/.test(line)) {
        return;
    }
    const contextEnd = Math.min(lines.length, i + 3);
    const afterContext = lines.slice(i, contextEnd).join('\n');
    const beforeContext = lines.slice(Math.max(0, i - 5), i + 1).join('\n');
    if (!/\.catch\b/.test(afterContext) && !/try\s*\{/.test(beforeContext)) {
        failures.push({
            gate: 'promise-safety',
            file: relPath,
            message: 'fetch() without error handling',
            severity: 'medium',
            line: i + 1,
        });
    }
}

/** Memory and skills governance for edits, plus security-pattern checks for both versions. */
function statelessChecks(content: string, relPath: string, config: Config, write: boolean): FailureEntry[] {
    const failures: FailureEntry[] = [];
    if (write) {
        checkGovernance(content, relPath, config, failures); // agent memory and skills files: their enforcement and credential scan
    }
    checkSecurityPatterns(content.split('\n'), relPath, failures);
    return failures;
}

/**
 * Check for critical security patterns.
 */
function checkSecurityPatterns(
    lines: string[],
    relPath: string,
    failures: FailureEntry[]
): void {
    const isTestFile = /\.(test|spec|example|mock)\./i.test(relPath);

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        checkHardcodedSecrets(line, i, relPath, isTestFile, failures);
        checkCommandInjection(line, i, relPath, failures);
    }
    if (!isTestFile) checkVendorKeys(lines.join('\n'), relPath, failures);
}

/** Credential formats a vendor issues: unambiguous in code, unlike entropy or variable-name guesses. */
const VENDOR_KEYS = new Set(['aws_access_key', 'openai_key', 'anthropic_key', 'github_token', 'stripe_key', 'slack_token', 'sendgrid_key', 'private_key', 'private_key_full']);

/** A real vendor key written into code, whatever the variable is called. */
function checkVendorKeys(content: string, relPath: string, failures: FailureEntry[]): void {
    for (const detection of scanInputForCredentials(content).detections) {
        if (!VENDOR_KEYS.has(detection.type) || !detection.position) continue;
        const raw = content.slice(detection.position.start, detection.position.end);
        if (/^pk_|_test_/.test(raw)) continue; // publishable and test keys are meant to be shared
        const line = content.slice(0, detection.position.start).split('\n').length;
        if (failures.some(f => f.gate === 'security-patterns' && f.line === line)) continue;
        failures.push({ gate: 'security-patterns', file: relPath, message: `${detection.description} in code`, severity: 'critical', line });
    }
}

function checkHardcodedSecrets(
    line: string, i: number, relPath: string, isTestFile: boolean, failures: FailureEntry[]
): void {
    if (isTestFile) {
        return;
    }
    if (/(?:api[_-]?key|secret|password|token)\s*[:=]\s*['"][A-Za-z0-9+/=]{20,}['"]/i.test(line)) {
        failures.push({
            gate: 'security-patterns',
            file: relPath,
            message: 'Possible hardcoded secret or API key',
            severity: 'critical',
            line: i + 1,
        });
    }
}

function checkCommandInjection(
    line: string, i: number, relPath: string, failures: FailureEntry[]
): void {
    if (/(?:exec|spawn|execSync|spawnSync)\s*\(.*\$\{/.test(line)) {
        failures.push({
            gate: 'security-patterns',
            file: relPath,
            message: 'Potential command injection: user input in shell command',
            severity: 'critical',
            line: i + 1,
        });
    }
}

// ── Rigour's own state (always on) ────────────────────────────────

/**
 * .rigour/ holds what decides a review: dismissals, check outcomes, learned rules, the review
 * ledger, operator scopes; the local state in the git directory (utils/local-state.ts) holds agent
 * sessions and the event log. Rigour writes both through its own commands and tools, never through
 * the agent's edit tool, so an agent edit there is refused whatever rigour.yml says.
 */
function isRigourState(relPath: string): boolean {
    return relPath.replace(/\\/g, '/').startsWith('.rigour/');
}

function rigourStateFailure(relPath: string): FailureEntry {
    return {
        gate: 'file-guard',
        file: relPath,
        message: `BLOCKED: "${relPath}" is Rigour's own state. Change it with Rigour's commands (rigour dismiss, rigour_review_ack, rigour_remember), not by editing the file.`,
        severity: 'critical',
    };
}

// ── Protected Paths Enforcement (real-time) ───────────────────────

/**
 * Block writes to protected paths defined in rigour.yml safety.protected_paths.
 * This runs in real-time via hooks — BEFORE the agent commits the write.
 */
function checkProtectedPaths(
    relPath: string,
    config: Config,
    failures: FailureEntry[]
): void {
    const protectedPaths = config.gates.safety?.protected_paths ?? [];
    if (protectedPaths.length === 0) return;

    const normalizedPath = relPath.replace(/\\/g, '/');

    const matched = protectedPaths.find(pattern => {
        const clean = pattern.replace('/**', '').replace('/*', '');
        if (normalizedPath === clean) return true;
        if (clean.endsWith('/')) return normalizedPath.startsWith(clean);
        return normalizedPath.startsWith(clean + '/');
    });

    if (matched) {
        failures.push({
            gate: 'file-guard',
            file: relPath,
            message: `BLOCKED: Agent cannot write to protected path "${relPath}" (matches ${matched}). CI/CD, docs, and config files require human review.`,
            severity: 'critical',
        });
    }
}

// ── Memory & Skills Governance (v4.2+) ────────────────────────────

/**
 * Simple glob matcher — handles exact paths, `*` (single segment),
 * and `**` (any depth). No external dependencies.
 */
function simpleGlob(filePath: string, pattern: string): boolean {
    // Exact match
    if (filePath === pattern) return true;

    // Convert glob to regex: ** → any path, * → single segment
    const regexStr = pattern
        .replace(/[.+^${}()|[\]\\]/g, '\\$&') // escape regex specials (except * and ?)
        .replace(/\*\*/g, '<<<DOUBLESTAR>>>')
        .replace(/\*/g, '[^/]*')
        .replace(/<<<DOUBLESTAR>>>/g, '.*');

    return new RegExp(`^${regexStr}$`).test(filePath);
}

/**
 * Intercept writes to agent-native memory AND skills files.
 *
 * Two separate enforcement layers:
 *   1. enforce_memory — blocks writes to CLAUDE.md, .clinerules, .windsurf/memories/
 *      → tells agent: "use rigour_remember instead"
 *   2. enforce_skills — blocks writes to .claude/skills/, .cursor/rules/, etc.
 *      → tells agent: "use rigour skills system instead"
 *
 * Both layers DLP-scan content for credentials regardless of blocking.
 *
 * Users can disable via rigour.yml:
 *   gates:
 *     governance:
 *       enabled: false          # disable everything
 *       enforce_memory: false   # allow native memory, still enforce skills
 *       enforce_skills: false   # allow native skills, still enforce memory
 *
 */
function checkGovernance(
    content: string,
    relPath: string,
    config: Config,
    failures: FailureEntry[]
): void {
    const gov = config.gates.governance;
    if (!gov?.enabled) return;

    const exemptPaths = gov.exempt_paths ?? [];
    const normalizedPath = relPath.replace(/\\/g, '/');

    // Check exemptions first (Rigour's own hook configs)
    const isExempt = exemptPaths.some(pattern =>
        simpleGlob(normalizedPath, pattern)
    );
    if (isExempt) return;

    // ── Check memory paths ──
    const memoryPaths = gov.protected_memory_paths ?? [];
    const isMemoryPath = memoryPaths.some(pattern =>
        simpleGlob(normalizedPath, pattern)
    );

    // ── Check skills paths ──
    const skillsPaths = gov.protected_skills_paths ?? [];
    const isSkillsPath = skillsPaths.some(pattern =>
        simpleGlob(normalizedPath, pattern)
    );

    if (!isMemoryPath && !isSkillsPath) return;

    // ── Enforcement: block memory writes ──
    if (isMemoryPath && gov.enforce_memory && gov.block_native_memory) {
        failures.push({
            gate: 'governance',
            file: relPath,
            message: `BLOCKED: Agent writing to native memory path "${relPath}". Use rigour_remember instead — it DLP-scans and persists safely to Rigour's memory (.git/rigour/memory.json)`,
            severity: 'critical',
        });
    }

    // ── Enforcement: block skills writes ──
    if (isSkillsPath && gov.enforce_skills) {
        failures.push({
            gate: 'governance-skills',
            file: relPath,
            message: `BLOCKED: Agent writing to native skills/rules path "${relPath}". Use Rigour skills system instead — governed, DLP-scanned, and auditable`,
            severity: 'critical',
        });
    }

    // ── DLP scan the content being written (always, regardless of block settings) ──
    const dlpResult = scanInputForCredentials(content);
    if (dlpResult.status !== 'clean') {
        for (const detection of dlpResult.detections) {
            failures.push({
                gate: 'governance-dlp',
                file: relPath,
                message: `${detection.description} found in agent ${isMemoryPath ? 'memory' : 'skills'} file. ${detection.recommendation}`,
                severity: detection.severity === 'critical' ? 'critical' : 'high',
            });
        }
    }
}
