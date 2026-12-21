import fs from 'fs-extra';
import path from 'path';
import chalk from 'chalk';
import yaml from 'yaml';
import { GateRunner, ConfigSchema, Logger, LogLevel, findingSummary, normalizeScopePatterns, noteLine, reportNotes, unjudgedLines, type Report, deepAnalysisError, Failure, recordScore, getScoreTrend, resolveDeepOptions, loadSettings, generateTemporalDriftReport, getProvenanceTrends, getQualityTrend, IncrementalCache, renderFullReport, type RenderOptions } from '@rigour-labs/core';
import type { DeepOptions } from '@rigour-labs/core';
import { input, select, Separator } from '@inquirer/prompts';
import { randomUUID } from 'crypto';

import { EXIT_PASS, EXIT_FAIL, EXIT_CONFIG_ERROR, EXIT_INTERNAL_ERROR, exitCodeFor } from './exit-codes.js';
import { deepProvider } from './deep-provider.js';
import { UsageError } from './review-config.js';
import { scoreNote } from './score-note.js';
import { checkOutputs } from './check-outputs.js';
import { assertOwnRepository } from '@rigour-labs/core/profile';
import { localStatePath } from '@rigour-labs/core';

export interface CheckOptions {
    ci?: boolean;
    json?: boolean;
    interactive?: boolean;
    config?: string;
    noCache?: boolean;
    cache?: boolean; // Commander sets this to false for --no-cache
    // Deep analysis options
    deep?: boolean;
    pro?: boolean;
    max?: boolean;
    modelPath?: string;
    apiKey?: string;
    provider?: string;
    apiBaseUrl?: string;
    modelName?: string;
    agents?: string; // String from CLI, parsed to number
    /** Every finding decides, advice included (the verdict before advice stopped failing a check). */
    strict?: boolean;
}


// Helper to log events for Rigour Studio
async function logStudioEvent(cwd: string, event: any) {
    if (!assertOwnRepository(cwd)) return;
    try {
        const eventsPath = localStatePath(cwd, "events.jsonl");
        await fs.ensureDir(path.dirname(eventsPath));
        const logEntry = JSON.stringify({
            id: randomUUID(),
            timestamp: new Date().toISOString(),
            ...event
        }) + "\n";
        await fs.appendFile(eventsPath, logEntry);
    } catch {
        // Silent fail
    }
}

export async function checkCommand(cwd: string, files: string[] = [], options: CheckOptions = {}) {
    const configPath = options.config ? path.resolve(cwd, options.config) : path.join(cwd, 'rigour.yml');
    const hasConfigFile = await fs.pathExists(configPath);

    // A file named with -c must exist; without one, a repository with no rigour.yml is checked with the defaults, as review does.
    if (!hasConfigFile && options.config) {
        if (options.json) {
            console.log(JSON.stringify({ error: 'CONFIG_ERROR', message: `Config file not found: ${configPath}` }));
        } else if (!options.ci) {
            console.error(chalk.red(`Error: Config file not found at ${configPath}.`));
        }
        process.exit(EXIT_CONFIG_ERROR);
    }

    try {
        const configContent = hasConfigFile ? await fs.readFile(configPath, 'utf-8') : '';
        const rawConfig = hasConfigFile ? yaml.parse(configContent) : {};
        const config = ConfigSchema.parse(rawConfig ?? {});
        const outputs = checkOutputs(cwd, config.output.report_path, hasConfigFile);

        const isDeep = !!options.deep || !!options.pro || !!options.max || !!options.apiKey;
        const isSilent = !!options.ci || !!options.json;
        // A person reads the verdict, not each gate's progress; warnings and errors still show (as in review).
        if (!isSilent) Logger.setLevel(LogLevel.WARN);
        if (!hasConfigFile && !isSilent) console.log(chalk.dim("No rigour.yml here: checking with Rigour's defaults (rigour setup --team writes one to tune them).\n"));
        // Cache only for non-deep runs; --strict decides differently from the cached run.
        const useCache = options.cache !== false && !options.noCache && !isDeep && !options.strict;

        // ── Incremental Cache: skip scan if no files changed ──
        if (useCache && files.length === 0) {
            try {
                const cache = new IncrementalCache(cwd);
                const { FileScanner } = await import('@rigour-labs/core');
                const allFiles = await FileScanner.findFiles({ cwd, ignore: config.ignore });
                const result = await cache.check(allFiles, configContent);

                if (result.hit && result.report) {
                    if (!isSilent) {
                        console.log(chalk.green(`⚡ No files changed — returning cached result (${result.checkMs}ms)\n`));
                    }

                    // Still write the report and record score
                    await fs.outputJson(outputs.report, result.report, { spaces: 2 });
                    recordScore(cwd, result.report);

                    if (options.json) {
                        process.stdout.write(JSON.stringify(result.report, null, 2) + '\n', () => {
                            process.exit(result.report!.status === 'PASS' ? EXIT_PASS : EXIT_FAIL);
                        });
                        return;
                    }

                    if (options.ci) {
                        const scoreStr = result.report.stats.score !== undefined ? ` (${result.report.stats.score}/100)` : '';
                        console.log(`${result.report.status}${scoreStr} (cached)`);
                        printCiNotes(result.report);
                        process.exit(result.report.status === 'PASS' ? EXIT_PASS : EXIT_FAIL);
                    }

                    renderStandardOutput(result.report, config);

                    const trend = getScoreTrend(cwd);
                    if (trend && trend.recentScores.length >= 3) {
                        const arrow = trend.direction === 'improving' ? chalk.green('↑') :
                                      trend.direction === 'degrading' ? chalk.red('↓') : chalk.dim('→');
                        const trendColor = trend.direction === 'improving' ? chalk.green :
                                           trend.direction === 'degrading' ? chalk.red : chalk.dim;
                        const scoresStr = trend.recentScores.map(s => String(s)).join(' → ');
                        console.log(trendColor(`\nScore Trend: ${scoresStr} (${trend.direction} ${arrow})`));
                    }

                    console.log(chalk.dim(`\nFinished in ${result.checkMs}ms (cached) | Score: ${result.report.stats.score ?? '?'}/100`));
                    const cachedNote = scoreNote(result.report.stats.score);
                    if (cachedNote) console.log(chalk.dim(cachedNote));
                    process.exit(result.report.status === 'PASS' ? EXIT_PASS : EXIT_FAIL);
                }
            } catch {
                // Cache check failed — proceed with full scan silently
            }
        }

        if (!isSilent) {
            if (isDeep) {
                console.log(chalk.blue.bold('Running Rigour checks + deep analysis...\n'));
            } else {
                console.log(chalk.blue('Running Rigour checks...\n'));
            }
        }

        const runner = new GateRunner(config);

        const requestId = randomUUID();
        await logStudioEvent(cwd, {
            type: "tool_call",
            requestId,
            tool: "rigour_check",
            arguments: { files, deep: isDeep }
        });

        // Build deep options if enabled
        // Merges CLI flags with ~/.rigour/settings.json (CLI flags win)
        let deepOpts: (DeepOptions & { onProgress?: (msg: string) => void }) | undefined;
        let resolvedDeepMode: { isLocal: boolean; provider: string } | undefined;
        if (isDeep) {
            const resolved = resolveDeepOptions({
                apiKey: options.apiKey,
                provider: options.provider,
                apiBaseUrl: options.apiBaseUrl,
                modelName: options.modelName,
            });

            // If settings.json provided an API key but user didn't pass --deep explicitly,
            // treat it as cloud mode
            const hasApiKey = !!resolved.apiKey;

            const agentCount = Math.max(1, parseInt(options.agents || '1', 10) || 1);

            deepOpts = {
                enabled: true,
                pro: !!options.pro,
                max: !!options.max,
                modelPath: options.modelPath,
                ...deepProvider(options.provider, resolved.provider, resolved.apiKey),
                apiBaseUrl: resolved.apiBaseUrl,
                modelName: resolved.modelName,
                agents: agentCount > 1 ? agentCount : undefined,
                onProgress: isSilent ? undefined : (msg: string) => {
                    process.stderr.write(msg + '\n');
                },
            };

            resolvedDeepMode = {
                isLocal: !hasApiKey || deepOpts.provider === 'local',
                provider: deepOpts.provider || 'cloud',
            };

            if (!isSilent) {
                if (!resolvedDeepMode.isLocal && !options.provider && !options.apiKey) {
                    console.log(chalk.yellow(`Deep execution defaulted to cloud (${resolvedDeepMode.provider}) from settings.`));
                    console.log(chalk.dim('Use `--provider local` to force local sidecar execution.\n'));
                } else if (options.provider === 'local' && hasApiKey) {
                    console.log(chalk.green('Deep execution forced to local (`--provider local`) even though an API key is configured.\n'));
                }
            }
        }

        const scope = files.length > 0 ? await normalizeScopePatterns(cwd, files) : undefined;
        const report = await runner.run(cwd, scope, deepOpts, { strict: !!options.strict });
        const deepError = deepAnalysisError(report);
        if (deepError && !options.json) console.error(chalk.red(`Deep analysis did not run: ${deepError}`));

        // Write machine report
        await fs.outputJson(outputs.report, report, { spaces: 2 });

        // Record score for trend tracking
        recordScore(cwd, report);

        // Save incremental cache for next run (non-deep only)
        if (useCache && files.length === 0) {
            try {
                const cache = new IncrementalCache(cwd);
                const { FileScanner } = await import('@rigour-labs/core');
                const allFiles = await FileScanner.findFiles({ cwd, ignore: config.ignore });
                await cache.save(allFiles, configContent, report);
            } catch {
                // Cache save is best-effort
            }
        }

        await logStudioEvent(cwd, {
            type: "tool_response",
            requestId,
            tool: "rigour_check",
            status: report.status === 'PASS' ? 'success' : 'error',
            content: [{ type: "text", text: `Audit Result: ${report.status}` }],
            _rigour_report: report
        });

        // Generate Fix Packet v2 on failure
        if (report.status === 'FAIL') {
            const { FixPacketService } = await import('@rigour-labs/core');
            const fixPacketService = new FixPacketService();
            const fixPacket = fixPacketService.generate(report, config);
            await fs.outputJson(outputs.fixPacket, fixPacket, { spaces: 2 });
        }

        // JSON output mode - use stdout.write for large outputs to avoid truncation
        if (options.json) {
            const jsonOutput = JSON.stringify(report, null, 2);
            process.stdout.write(jsonOutput + '\n', () => {
                process.exit(exitCodeFor(report));
            });
            return; // Wait for write callback
        }

        // CI mode: minimal output with score
        if (options.ci) {
            const notes = reportNotes(report);
            if (report.status === 'PASS') {
                const scoreStr = report.stats.score !== undefined ? ` (${report.stats.score}/100)` : '';
                console.log(`PASS${scoreStr}`);
            } else {
                const scoreStr = report.stats.score !== undefined ? ` Score: ${report.stats.score}/100` : '';
                const blocking = report.failures.filter((f: Failure) => !notes.includes(f));
                console.log(`FAIL: ${blocking.length} violation(s)${scoreStr}`);
                blocking.forEach((f: Failure) => {
                    const sev = (f.severity || 'medium').toUpperCase();
                    console.log(`  - [${sev}] [${f.id}] ${f.title}`);
                });
            }
            printCiNotes(report);
            process.exit(exitCodeFor(report));
        }

        if (options.interactive && report.status === 'FAIL') {
            await interactiveMode(report, config);
            process.exit(exitCodeFor(report));
        }

        // ─── HUMAN-READABLE OUTPUT (with deep analysis dopamine engineering) ───

        if (isDeep) {
            // Deep analysis output format (from product bible)
            renderDeepOutput(report, outputs.report, options, resolvedDeepMode);
        } else {
            // Standard AST-only output
            renderStandardOutput(report, config);
        }

        // Score trend display
        const trend = getScoreTrend(cwd);
        if (trend && trend.recentScores.length >= 3) {
            const arrow = trend.direction === 'improving' ? chalk.green('↑') :
                          trend.direction === 'degrading' ? chalk.red('↓') : chalk.dim('→');
            const trendColor = trend.direction === 'improving' ? chalk.green :
                               trend.direction === 'degrading' ? chalk.red : chalk.dim;
            const scoresStr = trend.recentScores.map(s => String(s)).join(' → ');
            console.log(trendColor(`\nScore Trend: ${scoresStr} (${trend.direction} ${arrow})`));
        }

        // Stats footer
        const footerParts = [`Finished in ${(report.stats.duration_ms / 1000).toFixed(1)}s`];
        if (report.stats.score !== undefined) {
            footerParts.push(`Score: ${report.stats.score}/100`);
        }
        console.log(chalk.dim('\n' + footerParts.join(' | ')));
        const note = scoreNote(report.stats.score);
        if (note) console.log(chalk.dim(note));

        process.exit(exitCodeFor(report));

    } catch (error: any) {
        if (error.name === 'ZodError') {
            if (options.json) {
                console.log(JSON.stringify({ error: 'CONFIG_ERROR', details: error.issues }));
            } else {
                console.error(chalk.red('\nInvalid rigour.yml configuration:'));
                error.issues.forEach((issue: any) => {
                    console.error(chalk.red(`  • ${issue.path.join('.')}: ${issue.message}`));
                });
            }
            process.exit(EXIT_CONFIG_ERROR);
        }

        if (error instanceof UsageError) {
            if (options.json) console.log(JSON.stringify({ error: 'INPUT_ERROR', message: error.message }));
            else console.error(chalk.red(`Error: ${error.message}`));
            process.exit(EXIT_CONFIG_ERROR);
        }
        if (options.json) {
            console.log(JSON.stringify({ error: 'INTERNAL_ERROR', message: error.message }));
        } else if (!options.ci) {
            console.error(chalk.red(`Internal error: ${error.message}`));
        }
        process.exit(EXIT_INTERNAL_ERROR);
    }
}

/**
 * Render deep analysis output — enhanced with detailed findings grouped by provenance.
 *
 * Shows:
 * - Score box at top (AI Health, Code Quality, Overall)
 * - Detailed findings table grouped by provenance:
 *   - Deep analysis findings (most detailed): severity, category, file:line, description, suggestion
 *   - AI drift findings: severity, title, files
 *   - Security findings: severity, title, hint
 *   - Traditional findings: severity, title
 * - Privacy badge and model info
 * - Summary count at end
 */
function renderDeepOutput(
    report: any,
    reportPath: string,
    options: CheckOptions,
    resolvedDeepMode?: { isLocal: boolean; provider: string }
) {
    const stats = report.stats;
    const isLocal = resolvedDeepMode?.isLocal ?? (stats.deep?.tier ? stats.deep.tier !== 'cloud' : !options.apiKey);
    const provider = resolvedDeepMode?.provider || options.provider || 'cloud';

    console.log('');

    if (report.status === 'PASS') {
        console.log(chalk.green.bold('  ✨ All quality gates passed.\n'));
    }

    // Score breakdown — the screenshottable moment
    const aiHealth = stats.ai_health_score ?? 100;
    const codeQuality = stats.code_quality_score ?? stats.structural_score ?? 100;
    const overall = stats.score ?? 100;

    const scoreColor = (score: number) =>
        score >= 80 ? chalk.green : score >= 60 ? chalk.yellow : chalk.red;

    console.log(`  ${chalk.bold('AI Health:')}     ${scoreColor(aiHealth).bold(aiHealth + '/100')}`);
    console.log(`  ${chalk.bold('Code Quality:')}  ${scoreColor(codeQuality).bold(codeQuality + '/100')}`);
    console.log(`  ${chalk.bold('Overall:')}       ${scoreColor(overall).bold(overall + '/100')}`);
    console.log('');

    // Privacy badge — this IS the marketing
    if (isLocal) {
        console.log(chalk.green('  🔒 Local sidecar/model execution. Code remains on this machine.'));
    } else {
        console.log(chalk.yellow(`  ☁️  Cloud provider execution. Code context may be sent to ${provider} API.`));
    }

    // Deep stats
    if (stats.deep?.skipped) console.log(chalk.yellow(`  Deep review skipped: ${stats.deep.skipped}`));
    else if (stats.deep) {
        const tier = stats.deep.tier === 'cloud' ? provider : stats.deep.tier;
        const model = stats.deep.model || 'unknown';
        const inferenceSec = stats.deep.total_ms ? (stats.deep.total_ms / 1000).toFixed(1) + 's' : '';
        console.log(chalk.dim(`  Model: ${model} (${tier}) ${inferenceSec}`));
    }

    console.log('');

    // ── Temporal Drift Trends ──
    try {
        const driftCwd = process.cwd();
        const trend = getQualityTrend(driftCwd);
        const provTrends = getProvenanceTrends(driftCwd);
        const hasTrends = trend !== 'stable' || provTrends.aiDrift !== 'stable' || provTrends.structural !== 'stable' || provTrends.security !== 'stable';

        if (hasTrends) {
            const trendIcon = trend === 'improving' ? chalk.green('↑') : trend === 'degrading' ? chalk.red('↓') : chalk.dim('→');
            const trendColor = trend === 'improving' ? chalk.green : trend === 'degrading' ? chalk.red : chalk.dim;
            console.log(`  ${chalk.bold('Trend:')}         ${trendIcon} ${trendColor(trend.toUpperCase())} (Z-score analysis)`);

            if (provTrends.aiDrift !== 'stable') {
                const c = provTrends.aiDrift === 'degrading' ? chalk.red : chalk.green;
                console.log(`  ${chalk.dim('  AI Drift:')}    ${c(provTrends.aiDrift)} (Z=${provTrends.aiDriftZScore})`);
            }
            if (provTrends.structural !== 'stable') {
                const c = provTrends.structural === 'degrading' ? chalk.red : chalk.green;
                console.log(`  ${chalk.dim('  Structural:')}  ${c(provTrends.structural)} (Z=${provTrends.structuralZScore})`);
            }
            if (provTrends.security !== 'stable') {
                const c = provTrends.security === 'degrading' ? chalk.red : chalk.green;
                console.log(`  ${chalk.dim('  Security:')}    ${c(provTrends.security)} (Z=${provTrends.securityZScore})`);
            }
            console.log('');
        }
    } catch {
        // Not enough historical data — skip silently
    }

    // Categorize findings by provenance
    const deepFailures = report.failures.filter((f: any) => f.provenance === 'deep-analysis');
    const aiDriftFailures = report.failures.filter((f: any) => f.provenance === 'ai-drift');
    const securityFailures = report.failures.filter((f: any) => f.provenance === 'security');
    const traditionalFailures = report.failures.filter((f: any) =>
        f.provenance !== 'deep-analysis' && f.provenance !== 'ai-drift' && f.provenance !== 'security'
    );

    // DEEP ANALYSIS FINDINGS — most detailed
    if (deepFailures.length > 0) {
        console.log(chalk.bold(`  ── Deep Analysis Findings (${deepFailures.length} verified) ──\n`));
        for (const failure of deepFailures) {
            const sev = severityIcon(failure.severity);
            const cat = failure.category || failure.id;
            const catLabel = formatCategory(cat);

            // Extract file and line from files array if available
            let fileLocation = '';
            if (failure.files && failure.files.length > 0) {
                fileLocation = failure.files[0];
            }

            // Description: its first sentence, whole; only one past CLIP_AT characters is cut, at a word.
            const descDisplay = findingSummary(failure.details || failure.title);

            // Suggestion from hint
            const suggestion = failure.hint || failure.suggestion || '';

            console.log(`  ${sev} [${catLabel}] ${fileLocation}`);
            console.log(`       ${descDisplay}`);

            if (suggestion) {
                console.log(`       → ${suggestion}`);
            }

            // Show confidence and verified status if available
            if (failure.confidence !== undefined || failure.verified !== undefined) {
                const confStr = failure.confidence !== undefined ? ` (${(failure.confidence * 100).toFixed(0)}% conf)` : '';
                const verStr = failure.verified !== undefined ? ` [${failure.verified ? 'verified' : 'unverified'}]` : '';
                console.log(chalk.dim(`       ${confStr}${verStr}`));
            }

            console.log('');
        }
    }

    // AI DRIFT FINDINGS
    if (aiDriftFailures.length > 0) {
        console.log(chalk.bold(`  ── AI Drift Findings (${aiDriftFailures.length}) ──\n`));
        for (const failure of aiDriftFailures) {
            const sev = severityIcon(failure.severity);
            console.log(`  ${sev} ${failure.title}`);

            if (failure.files && failure.files.length > 0) {
                console.log(`       Files: ${failure.files.slice(0, 3).join(', ')}${failure.files.length > 3 ? ` +${failure.files.length - 3}` : ''}`);
            }
            console.log('');
        }
    }

    // SECURITY FINDINGS
    if (securityFailures.length > 0) {
        console.log(chalk.bold(`  ── Security Findings (${securityFailures.length}) ──\n`));
        for (const failure of securityFailures) {
            const sev = severityIcon(failure.severity);
            console.log(`  ${sev} ${failure.title}`);

            if (failure.hint) {
                console.log(chalk.cyan(`       Hint: ${failure.hint}`));
            }
            console.log('');
        }
    }

    // TRADITIONAL FINDINGS
    if (traditionalFailures.length > 0) {
        console.log(chalk.bold(`  ── Traditional Quality Findings (${traditionalFailures.length}) ──\n`));
        for (const failure of traditionalFailures) {
            const sev = severityIcon(failure.severity);
            const prov = failure.provenance ? chalk.dim(`[${failure.provenance}]`) : '';
            console.log(`  ${sev} ${prov} ${failure.title}`);
            console.log('');
        }
    }

    // Summary count at the end
    if (deepFailures.length > 0 || aiDriftFailures.length > 0 || securityFailures.length > 0 || traditionalFailures.length > 0) {
        const summary = [
            deepFailures.length > 0 ? `${deepFailures.length} deep` : null,
            aiDriftFailures.length > 0 ? `${aiDriftFailures.length} ai-drift` : null,
            securityFailures.length > 0 ? `${securityFailures.length} security` : null,
            traditionalFailures.length > 0 ? `${traditionalFailures.length} traditional` : null
        ].filter(Boolean).join(' | ');

        console.log(chalk.dim(`  ${summary}`));
        console.log('');
    }

    console.log(chalk.yellow(`  See ${reportPath} for full details.`));
}

/**
 * Render standard AST-only output — uses shared terminal renderer.
 */
/** `--ci`: each note on its own line, after the verdict it does not change. */
function printCiNotes(report: Report): void {
    for (const note of reportNotes(report)) console.log(`  - [NOTE] [${note.id}] ${noteLine(note)}`);
    for (const line of unjudgedLines(report)) console.log(`  - [INFO] ${line}`);
}

function renderStandardOutput(report: any, _config: any) {
    const trend = getScoreTrend(process.cwd());
    // No Brain line: a check does not count learned patterns, and "learned 0 patterns" on every run said nothing.
    const renderOpts: RenderOptions = { showBrain: false };

    if (trend && trend.recentScores.length >= 3) {
        renderOpts.recentScores = trend.recentScores;
        renderOpts.brainTrend = trend.direction as 'improving' | 'degrading' | 'stable';
    }

    console.log(renderFullReport(report, renderOpts));
}

function severityIcon(s?: string): string {
    switch (s) {
        case 'critical': return chalk.red.bold('CRIT');
        case 'high': return chalk.red('HIGH');
        case 'medium': return chalk.yellow('MED ');
        case 'low': return chalk.dim('LOW ');
        case 'info': return chalk.dim('INFO');
        default: return chalk.yellow('MED ');
    }
}

function formatCategory(cat: string): string {
    const labels: Record<string, string> = {
        srp_violation: 'SOLID: Single Responsibility',
        ocp_violation: 'SOLID: Open/Closed',
        lsp_violation: 'SOLID: Liskov Substitution',
        isp_violation: 'SOLID: Interface Segregation',
        dip_violation: 'SOLID: Dependency Inversion',
        dry_violation: 'DRY',
        god_class: 'Pattern: God class',
        god_function: 'Pattern: God function',
        feature_envy: 'Pattern: Feature envy',
        shotgun_surgery: 'Pattern: Shotgun surgery',
        long_params: 'Params',
        data_clump: 'Data clump',
        inappropriate_intimacy: 'Coupling',
        error_inconsistency: 'Error handling',
        empty_catch: 'Empty catch',
        test_quality: 'Test quality',
        code_smell: 'Code smell',
        architecture: 'Architecture',
        language_idiom: 'Idiom',
    };
    return labels[cat] || cat;
}

async function interactiveMode(report: any, config: any) {
    console.clear();
    console.log(chalk.bold.blue('══ Rigour Interactive Review ══\n'));
    console.log(chalk.yellow(`${report.failures.length} violations found.\n`));

    const choices: Array<{ name: string; value: number } | Separator> = report.failures.map((f: Failure, i: number) => ({
        name: `[${f.id}] ${f.title}`,
        value: i
    }));

    choices.push(new Separator());
    choices.push({ name: 'Exit', value: -1 });

    let exit = false;
    while (!exit) {
        const index = await select({ message: 'Select a violation to view details:', choices, pageSize: 15 });

        if (index === -1) {
            exit = true;
            continue;
        }

        const failure = report.failures[index];
        console.clear();
        console.log(chalk.bold.red(`\nViolation: ${failure.title}`));
        console.log(chalk.dim(`ID: ${failure.id}`));
        console.log(`\n${chalk.bold('Details:')}\n${failure.details}`);

        if (failure.files && failure.files.length > 0) {
            console.log(`\n${chalk.bold('Impacted Files:')}`);
            failure.files.forEach((f: string) => console.log(chalk.dim(`  - ${f}`)));
        }

        if (failure.hint) {
            console.log(`\n${chalk.bold.cyan('Hint:')} ${failure.hint}`);
        }

        // Show deep analysis metadata if present
        if ((failure as any).confidence !== undefined) {
            console.log(`\n${chalk.bold('Confidence:')} ${((failure as any).confidence * 100).toFixed(0)}%`);
        }
        if ((failure as any).verified !== undefined) {
            console.log(`${chalk.bold('Verified:')} ${(failure as any).verified ? chalk.green('Yes') : chalk.red('No')}`);
        }

        console.log(chalk.dim('\n' + '─'.repeat(40)));
        await input({ message: 'Press Enter to return to list...' });
        console.clear();
        console.log(chalk.bold.blue('══ Rigour Interactive Review ══\n'));
    }
}
