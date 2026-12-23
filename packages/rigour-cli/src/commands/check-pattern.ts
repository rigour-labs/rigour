/**
 * Pattern Check CLI Command
 *
 * Wraps the same core logic as the MCP `rigour_check_pattern` tool.
 * Three-layer check before creating new code:
 * 1. Reinvention detection (pattern index fuzzy match)
 * 2. Staleness / anti-pattern detection
 * 3. Security / CVE check (when intent includes imports)
 *
 * Usage:
 *   rigour check-pattern --name useDebounce --type hook --intent "debounce user input"
 *   rigour check-pattern --name formatDate --type function --json
 */
import chalk from 'chalk';
import {
    assessPattern,
    loadPatternIndex,
    getDefaultIndexPath,
    namesByFile,
    SecurityDetector,
} from '@rigour-labs/core/pattern-index';

const EXIT_PASS = 0;
const EXIT_FAIL = 1;
const EXIT_INTERNAL_ERROR = 3;

export interface CheckPatternOptions {
    name: string;
    type?: string;
    intent?: string;
    /** The file it is or will be in: when it is written there already, its code is looked for under any name. */
    file?: string;
    json?: boolean;
}

export async function checkPatternCommand(cwd: string, options: CheckPatternOptions) {
    const { name: patternName, type, intent } = options;

    if (!patternName) {
        if (options.json) {
            console.log(JSON.stringify({ error: 'INPUT_ERROR', message: '--name is required' }));
        } else {
            console.error(chalk.red('Error: --name is required.'));
        }
        process.exit(EXIT_FAIL);
    }

    try {
        const findings: Array<{
            level: 'error' | 'warning' | 'info';
            category: string;
            message: string;
            suggestion?: string;
        }> = [];

        // 1. Check for Reinvention
        const indexPath = getDefaultIndexPath(cwd);
        const index = await loadPatternIndex(indexPath);
        if (index) {
            const assessment = await assessPattern(cwd, index, { name: patternName, type, intent, ...(options.file ? { file: options.file } : {}) });
            if (assessment.match) {
                const best = assessment.match.pattern;
                findings.push({
                    level: assessment.action === 'BLOCK' ? 'error' : 'warning',
                    category: 'reinvention',
                    message: `${assessment.action === 'BLOCK' ? 'Already exists' : 'Similar pattern exists'}: "${best.name}" in ${best.file}:${best.line} (${assessment.match.matchType}, ${assessment.match.confidence}%)`,
                    suggestion: assessment.suggestion,
                });
            }
            for (const line of namesByFile(assessment.candidates ?? [])) {
                findings.push({ level: 'info', category: 'candidate', message: `May do it already, by its name only: ${line}` });
            }
            for (const issue of assessment.deprecations) {
                findings.push({ level: 'warning', category: 'staleness', message: `The existing function: ${issue.reason}`, suggestion: issue.replacement });
            }
        } else {
            findings.push({
                level: 'info',
                category: 'index_missing',
                message: 'Pattern index not found. Run `rigour index` to enable reinvention detection.',
            });
        }

        // 3. Security / CVE check (when intent suggests imports)
        if (intent && intent.includes('import')) {
            const security = new SecurityDetector(cwd);
            const audit = await security.runAudit();
            const relatedVulns = audit.vulnerabilities.filter((v: any) =>
                patternName.toLowerCase().includes(v.packageName.toLowerCase()) ||
                intent.toLowerCase().includes(v.packageName.toLowerCase())
            );
            if (relatedVulns.length > 0) {
                for (const v of relatedVulns) {
                    findings.push({
                        level: 'error',
                        category: 'security',
                        message: `[${v.severity.toUpperCase()}] ${v.packageName}: ${v.title}`,
                        suggestion: v.url,
                    });
                }
            }
        }

        // Determine overall status
        const hasErrors = findings.some(f => f.level === 'error');
        const hasWarnings = findings.some(f => f.level === 'warning');
        const status = hasErrors ? 'FAIL' : 'PASS';

        // Determine recommendation
        let recommendation = 'Proceed with implementation.';
        if (findings.some(f => f.category === 'reinvention')) {
            recommendation = 'STOP and REUSE the existing pattern. Do not create a duplicate.';
        } else if (findings.some(f => f.category === 'security')) {
            recommendation = 'STOP and update dependencies or find an alternative.';
        } else if (hasWarnings) {
            recommendation = 'Proceed with caution, addressing the warnings above.';
        } else if (findings.some(f => f.category === 'candidate')) {
            recommendation = 'Open the candidates that sound right and reuse what does it; write your own only when none does.';
        }

        // JSON output
        if (options.json) {
            const jsonOutput = JSON.stringify({
                status,
                pattern: patternName,
                type: type || 'function',
                intent: intent || '',
                findings,
                recommendation,
            }, null, 2);
            process.stdout.write(jsonOutput + '\n', () => {
                process.exit(status === 'PASS' ? EXIT_PASS : EXIT_FAIL);
            });
            return;
        }

        // Human-readable output
        console.log(chalk.bold(`\nPattern Check: ${patternName}\n`));

        if (findings.length === 0) {
            console.log(chalk.green(`✅ No existing code found for "${patternName}", by its name and words.\n`));
        } else {
            for (const f of findings) {
                const icon = f.level === 'error' ? chalk.red('🚨') :
                             f.level === 'warning' ? chalk.yellow('⚠️') :
                             chalk.dim('ℹ️');
                console.log(`${icon} [${f.category.toUpperCase()}] ${f.message}`);
                if (f.suggestion) {
                    console.log(chalk.cyan(`   → ${f.suggestion}`));
                }
            }
            console.log('');
        }

        console.log(chalk.bold(`Recommendation: ${recommendation}\n`));
        process.exit(status === 'PASS' ? EXIT_PASS : EXIT_FAIL);

    } catch (error: any) {
        if (options.json) {
            console.log(JSON.stringify({ error: 'INTERNAL_ERROR', message: error.message }));
        } else {
            console.error(chalk.red(`Internal error: ${error.message}`));
        }
        process.exit(EXIT_INTERNAL_ERROR);
    }
}
