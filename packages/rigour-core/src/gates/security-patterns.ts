/**
 * Security Patterns Gate
 *
 * Detects code-level security vulnerabilities for frontier models
 * that may generate insecure patterns at scale.
 *
 * Patterns covered:
 * - SQL Injection
 * - XSS (Cross-Site Scripting)
 * - Path Traversal
 * - Hardcoded Secrets
 * - Insecure Randomness
 * - Command Injection
 */

import { codeOffsets } from '../utils/code-mask.js';
import { Gate, GateContext } from './base.js';
import { Failure, Provenance } from '../types/index.js';
import { FileScanner } from '../utils/scanner.js';
import { Logger } from '../utils/logger.js';
import { FIX_BY_TYPE, FIX_UNKNOWN, ROTATE_BY_STATE, VULNERABILITY_PATTERNS } from './security-patterns-data.js';
import { isLineCommitted } from '../utils/committed-line.js';
import { isPlaceholderSecret, secretValueOf } from './secret-values.js';
import { findUnsafeShellCalls } from './security-command-execution.js';
import fs from 'fs-extra';
import path from 'path';

export interface SecurityVulnerability {
    type: string;
    severity: 'critical' | 'high' | 'medium' | 'low';
    file: string;
    line: number;
    match: string;
    description: string;
    cwe?: string;
    /** The pattern is a credential format only a real secret has (security-patterns-data.ts `proven`). */
    proven?: true;
}

/** A file's kind for the patterns' `languages`: its extension, and `env` for a .env file (.env, .env.local), which has none. */
function fileKind(file: string): string {
    return /^\.env(?:\.|$)/.test(path.basename(file)) ? 'env' : path.extname(file).slice(1);
}

/**
 * The fix for this kind of finding, after what was found; a secret is shown by its first characters only. A hard-coded
 * secret's fix says to rotate the key only when its line is in a commit (`committed`), never for code not yet committed.
 */
function securityHint(vuln: Pick<SecurityVulnerability, 'type' | 'match'>, committed?: boolean): string {
    const found = vuln.type === 'hardcoded_secrets' || vuln.type === 'secret_assignment' ? `${vuln.match.slice(0, 4)}…` : `${vuln.match.slice(0, 60)}…`;
    const fix = FIX_BY_TYPE[vuln.type] ?? FIX_UNKNOWN;
    if (vuln.type !== 'hardcoded_secrets') return `Found: "${found}". ${fix}`;
    return `Found: "${found}". ${fix} ${ROTATE_BY_STATE[committed === undefined ? 'unknown' : committed ? 'committed' : 'uncommitted']}`;
}

/** The gate's id: in a review's summary, and among its `gateErrors` when it crashed (the credential check could not run). */
export const SECURITY_PATTERNS_GATE = 'security-patterns';

/** A finding's title for a kind of vulnerability: `Security: HARDCODED SECRETS`. */
function typeTitle(type: string): string {
    return `Security: ${type.replace('_', ' ').toUpperCase()}`;
}

/**
 * Whether a finding is a credential in a real secret's format (a provider's key, a private key): every
 * `hardcoded_secrets` pattern is one (security-patterns-data.ts `proven`). What still blocks a push in report-only.
 */
export function isCredentialFinding(failure: Pick<Failure, 'id' | 'title'>): boolean {
    return failure.id === SECURITY_PATTERNS_GATE && failure.title === typeTitle('hardcoded_secrets');
}

export interface SecurityPatternsConfig {
    enabled?: boolean;
    sql_injection?: boolean;
    xss?: boolean;
    path_traversal?: boolean;
    hardcoded_secrets?: boolean;
    /** A secret-named key given a literal that is no placeholder (`password = "…"`, `DB_PASSWORD=…`): a note. */
    secret_assignments?: boolean;
    insecure_randomness?: boolean;
    command_injection?: boolean;
    redos?: boolean;
    overly_permissive?: boolean;
    unsafe_output?: boolean;
    missing_input_validation?: boolean;
    block_on_severity?: 'critical' | 'high' | 'medium' | 'low';
    /** Opt in: every pattern blocks, not only the credential formats. */
    block?: boolean;
}


/**
 * A provider's documented example or placeholder key, which docs, comments and SDK samples carry everywhere: AWS's
 * documented example access key (the one ending in EXAMPLE), or a Stripe live key of all x's or 0's or spelling out
 * "your". A proven pattern never fires on one. No key is spelled out here: the release scan refuses any tarball with
 * a credential-shaped string, whoever's it is.
 */
export function isDocumentedExampleKey(match: string): boolean {
    // Each exclusion is scoped to its own key shape: a random token (ghp_, sk-) can contain "your" by chance.
    return /^AKIA[0-9A-Z]*EXAMPLE$/.test(match) || /^(?:sk|rk)_live_(?:x+|0+)$/i.test(match) || /^(?:sk|rk)_live_\w*your/i.test(match);
}

/** Files the credential and pattern scans pass over: tests, fixtures, examples, build output, .env templates. */
function isSkippedSecurityFile(file: string): boolean {
    const normalized = file.replace(/\\/g, '/');
    // Skip common non-source directories
    if (/\/(?:examples|studio-dist|dist|build|coverage|target|out)\//.test(`/${normalized}`)) return true;
    // Skip test directories: __tests__/, tests/, test/, __test__/, e2e/, fixtures/, mocks/
    if (/\/(?:__tests__|tests|test|__test__|e2e|fixtures|__fixtures__|mocks|__mocks__|testdata)\//.test(`/${normalized}`)) return true;
    // A .env template documents the variables, it holds no secret: .env.example, .env.sample, .env.template.
    if (/(?:^|\/)\.env\.(?:example|sample|template|dist)$/i.test(normalized)) return true;
    if (/\/commands\/demo(?:-|\/)/.test(`/${normalized}`)) return true;
    if (/\/gates\/deprecated-apis-rules(?:-node|-lang)?\.ts$/i.test(normalized)) return true;
    // Skip test files: *.test.ts, *.spec.ts (JS/TS/Java)
    if (/\.(test|spec)\.(?:ts|tsx|js|jsx|py|java|go)$/i.test(normalized)) return true;
    // Skip Go test files: *_test.go
    if (/_test\.go$/i.test(normalized)) return true;
    // Skip Python test files: test_*.py, *_test.py, conftest.py
    if (/(?:^|\/)test_[^/]+\.py$/i.test(normalized)) return true;
    if (/_test\.py$/i.test(normalized)) return true;
    if (/(?:^|\/)conftest\.py$/i.test(normalized)) return true;
    // Skip Java/Kotlin test files in src/test/ directories
    if (/\/src\/test\//.test(`/${normalized}`)) return true;
    // Skip E2E test files by naming convention
    if (/[._-]e2e[._-]/i.test(normalized) || /E2E/i.test(path.basename(normalized))) return true;
    return false;
}

/**
 * Whether the review reads this file for credentials: its default file set (the gate's `scanPatterns` and `ignore`)
 * less the files it skips (`isSkippedSecurityFile`).
 */
function scannedForCredentials(file: string): boolean {
    const normalized = file.replace(/\\/g, '/');
    if (/(?:^|\/)(?:node_modules|dist|build|\.next|coverage)\//.test(normalized)) return false;
    if (/(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml|composer\.lock|[^/]*\.lock\.json)$/.test(normalized)) return false;
    if (!/\.(?:ts|js|tsx|jsx|py|java|go|json|yml|yaml|toml|properties|ini)$/i.test(normalized) && !/^\.env/.test(path.basename(normalized))) return false;
    return !isSkippedSecurityFile(normalized);
}

/** Whether a pattern reads files of this kind (`ts`, `env`, ...). */
function appliesTo(pattern: { languages: string[] }, ext: string): boolean {
    return pattern.languages.includes('*') || pattern.languages.includes(ext);
}

/** A secret's value that is a placeholder, a reference, a test value or a documented example is no secret. */
function isNoSecret(match: string): boolean {
    const value = secretValueOf(match);
    return (value !== undefined && isPlaceholderSecret(value)) || isDocumentedExampleKey(match);
}

/** A credential in a real secret's format (a `hardcoded_secrets` pattern), found in some text of a file. */
export interface CredentialMatch { line: number; description: string; match: string }

/**
 * The credentials in a real secret's format in `content`, read as the text of `file`: what the review reports as
 * `Security: HARDCODED SECRETS`, with the same files skipped (tests, fixtures, examples) and the same placeholders and
 * documented example keys passed over. `content` may be any lines of the file (a commit's added lines): `lines`, when
 * given, is the file's line number of each line of `content`.
 */
export function findCredentials(content: string, file: string, lines?: number[]): CredentialMatch[] {
    if (!scannedForCredentials(file)) return [];
    const ext = fileKind(file);
    const found: CredentialMatch[] = [];
    for (const pattern of VULNERABILITY_PATTERNS) {
        if (pattern.type !== 'hardcoded_secrets' || !appliesTo(pattern, ext)) continue;
        const regex = new RegExp(pattern.regex.source, pattern.regex.flags.includes('g') ? pattern.regex.flags : `${pattern.regex.flags}g`);
        for (let match = regex.exec(content); match; match = regex.exec(content)) {
            if (isNoSecret(match[0])) continue;
            const index = content.slice(0, match.index).split('\n').length - 1;
            found.push({ line: lines?.[index] ?? index + 1, description: pattern.description, match: match[0] });
        }
    }
    return found.sort((a, b) => a.line - b.line);
}

export class SecurityPatternsGate extends Gate {
    private config: SecurityPatternsConfig;
    private severityOrder = { critical: 0, high: 1, medium: 2, low: 3 };

    constructor(config: SecurityPatternsConfig = {}) {
        super(SECURITY_PATTERNS_GATE, 'Security Pattern Detection');
        this.config = {
            enabled: config.enabled ?? true,
            sql_injection: config.sql_injection ?? true,
            xss: config.xss ?? true,
            path_traversal: config.path_traversal ?? true,
            hardcoded_secrets: config.hardcoded_secrets ?? true,
            secret_assignments: config.secret_assignments ?? true,
            insecure_randomness: config.insecure_randomness ?? true,
            command_injection: config.command_injection ?? true,
            redos: config.redos ?? true,
            overly_permissive: config.overly_permissive ?? true,
            unsafe_output: config.unsafe_output ?? true,
            missing_input_validation: config.missing_input_validation ?? true,
            block_on_severity: config.block_on_severity ?? 'high',
            block: config.block ?? false,
        };
    }

    protected get provenance(): Provenance { return 'security'; }

    async run(context: GateContext): Promise<Failure[]> {
        if (!this.config.enabled) {
            return [];
        }

        const failures: Failure[] = [];
        const vulnerabilities: SecurityVulnerability[] = [];

        // Code, and the config files a plain-assignment secret is committed in; each pattern still picks its own file types.
        const scanPatterns = context.patterns || ['**/*.{ts,js,tsx,jsx,py,java,go,json,yml,yaml,toml,properties,ini}', '**/.env*'];
        const files = await FileScanner.findFiles({
            cwd: context.cwd,
            patterns: scanPatterns,
            ignore: [...(context.ignore || []), '**/node_modules/**', '**/dist/**', '**/build/**', '**/.next/**', '**/coverage/**', '**/package-lock.json', '**/pnpm-lock.yaml', '**/*.lock.json', '**/composer.lock'],
        });

        const scanFiles = files.filter(file => !isSkippedSecurityFile(file));
        Logger.info(`Security Patterns Gate: Scanning ${scanFiles.length} files`);

        for (const file of scanFiles) {
            try {
                const fullPath = path.join(context.cwd, file);
                const content = await fs.readFile(fullPath, 'utf-8');
                const ext = fileKind(file);

                this.scanFileForVulnerabilities(content, file, ext, vulnerabilities);
            } catch (e) { }
        }

        // Filter by enabled checks
        const filteredVulns = vulnerabilities.filter(v => {
            switch (v.type) {
                case 'sql_injection': return this.config.sql_injection;
                case 'xss': return this.config.xss;
                case 'path_traversal': return this.config.path_traversal;
                case 'hardcoded_secrets': return this.config.hardcoded_secrets;
                case 'secret_assignment': return this.config.secret_assignments;
                case 'insecure_randomness': return this.config.insecure_randomness;
                case 'command_injection': return this.config.command_injection;
                case 'redos': return this.config.redos;
                case 'overly_permissive': return this.config.overly_permissive;
                case 'unsafe_output': return this.config.unsafe_output;
                case 'missing_input_validation': return this.config.missing_input_validation;
                default: return true;
            }
        });

        // Sort by severity
        filteredVulns.sort((a, b) =>
            this.severityOrder[a.severity] - this.severityOrder[b.severity]
        );

        // Convert to failures based on block_on_severity threshold
        const blockThreshold = this.severityOrder[this.config.block_on_severity ?? 'high'];

        for (const vuln of filteredVulns) {
            if (this.severityOrder[vuln.severity] <= blockThreshold) {
                // A credential format is the fact itself: proven. Every other pattern cannot see whether its input is
                // trusted (a constant, an allow-listed value): likely, unless the team opts in (security.block).
                failures.push({
                    ...this.createFailure(
                        `[${vuln.cwe}] ${vuln.description}`,
                        [vuln.file],
                        securityHint(vuln, vuln.type === 'hardcoded_secrets' ? isLineCommitted(context.cwd, vuln.file, vuln.line) : undefined),
                        typeTitle(vuln.type),
                        vuln.line,
                        vuln.line,
                        vuln.severity
                    ),
                    certainty: vuln.proven || this.config.block ? 'proven' : 'likely',
                });
            }
        }

        if (filteredVulns.length > 0 && failures.length === 0) {
            // Vulnerabilities found but below threshold - log info
            Logger.info(`Security scan found ${filteredVulns.length} issues below ${this.config.block_on_severity} threshold`);
        }

        return failures;
    }

    private scanFileForVulnerabilities(
        content: string,
        file: string,
        ext: string,
        vulnerabilities: SecurityVulnerability[]
    ): void {
        if (ext === 'ts' || ext === 'js') {
            for (const call of findUnsafeShellCalls(content, file)) {
                vulnerabilities.push({
                    type: 'command_injection', severity: 'critical', file,
                    line: call.line, match: call.text,
                    description: 'Potential command injection: shell execution with user input',
                    cwe: 'CWE-78',
                });
            }
        }

        // A call written in a message or a comment is not a call: a pattern of that kind counts only from code.
        const isCode = codeOffsets(content, ext);
        for (const pattern of VULNERABILITY_PATTERNS) {
            // Check if pattern applies to this file type
            if (!appliesTo(pattern, ext)) continue;

            // Reset regex state
            pattern.regex.lastIndex = 0;

            let match;
            while ((match = pattern.regex.exec(content)) !== null) {
                if (pattern.where !== 'anywhere' && !isCode(match.index)) continue;
                // A secret's value that is a placeholder, a reference, a test value or a documented example is no secret.
                if ((pattern.type === 'hardcoded_secrets' || pattern.type === 'secret_assignment') && isNoSecret(match[0])) continue;

                // For XSS: check if innerHTML/dangerouslySetInnerHTML is wrapped in a sanitizer
                if (pattern.type === 'xss' && this.isSanitizedAssignment(match[0])) {
                    continue;
                }

                // Find line number
                const beforeMatch = content.slice(0, match.index);
                const lineNumber = beforeMatch.split('\n').length;

                vulnerabilities.push({
                    type: pattern.type,
                    severity: pattern.severity,
                    file,
                    line: lineNumber,
                    match: match[0],
                    description: pattern.description,
                    cwe: pattern.cwe,
                    ...(pattern.proven ? { proven: true as const } : {}),
                });
            }
        }
    }

    /**
     * Check if an innerHTML or dangerouslySetInnerHTML assignment is wrapped in a sanitizer.
     * Known sanitizers: DOMPurify.sanitize(), sanitize(), xss(), escapeHtml(), htmlEncode().
     */
    private isSanitizedAssignment(matchText: string): boolean {
        const sanitizers = [
            'sanitize(', 'DOMPurify.sanitize(', 'dompurify.sanitize(',
            'xss(', 'escape(', 'escapeHtml(', 'htmlEncode(',
            'sanitizeHtml(', 'clean(', 'purify(',
        ];
        const rhs = matchText.includes('=') ? matchText.split('=').slice(1).join('=') : matchText;
        return sanitizers.some(s => rhs.toLowerCase().includes(s.toLowerCase()));
    }

}

/**
 * Quick helper to check a single file for security issues
 */
export async function checkSecurityPatterns(
    filePath: string,
    config: SecurityPatternsConfig = { enabled: true }
): Promise<SecurityVulnerability[]> {
    const gate = new SecurityPatternsGate(config);
    const content = await fs.readFile(filePath, 'utf-8');
    const ext = fileKind(filePath);
    const vulnerabilities: SecurityVulnerability[] = [];

    // Use the private method via reflection for testing
    (gate as any).scanFileForVulnerabilities(content, filePath, ext, vulnerabilities);

    return vulnerabilities;
}
