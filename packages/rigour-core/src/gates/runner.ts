import { Gate } from './base.js';
import { Failure, Config, Report, RunStatus, Status, Severity, Provenance, SEVERITY_WEIGHTS, DeepOptions } from '../types/index.js';
import { runDeepAnalysis } from './deep-runner.js';
import { persistAndReinforce } from '../storage/local-memory.js';
import { splitCommand } from '../utils/command-line.js';
import { recordGateRun, type ProvenanceRunData } from '../services/adaptive-thresholds.js';
import { FileGate } from './file.js';
import { ContentGate } from './content.js';
import { StructureGate } from './structure.js';
import { ASTGate } from './ast.js';
import { FileGuardGate } from './safety.js';
import { DependencyGate } from './dependency.js';
import { CoverageGate } from './coverage.js';
import { ContextGate } from './context.js';
import { ContextEngine } from '../services/context-engine.js';
import { EnvironmentGate } from './environment.js';
import { RetryLoopBreakerGate } from './retry-loop-breaker.js';
import { AgentTeamGate } from './agent-team.js';
import { CheckpointGate } from './checkpoint.js';
import { SecurityPatternsGate } from './security-patterns.js';
import { FrontendSecretExposureGate } from './frontend-secret-exposure.js';
import { DuplicationDriftGate } from './duplication-drift/index.js';
import { HallucinatedImportsGate } from './hallucinated-imports/index.js';
import { InconsistentErrorHandlingGate } from './inconsistent-error-handling.js';
import { ContextWindowArtifactsGate } from './context-window-artifacts.js';
import { PromiseSafetyGate } from './promise-safety.js';
import { PhantomApisGate } from './phantom-apis.js';
import { DeprecatedApisGate } from './deprecated-apis.js';
import { TestQualityGate } from './test-quality.js';
import { SideEffectAnalysisGate } from './side-effect-analysis/index.js';
import { StyleDriftGate } from './style-drift.js';
import { SemanticBugsGate } from './semantic-bugs.js';
import { LogicDriftGate } from './logic-drift.js';
import { UnindexedReadsGate } from './unindexed-reads/index.js';
import { WriteContractGate } from './write-contract/index.js';
import { DeprecatedDependenciesGate } from './deprecated-dependencies.js';
import { execa } from 'execa';
import { Logger } from '../utils/logger.js';
import { FileSystemCache } from '../services/filesystem-cache.js';
import { onChangedLines, settledChecks } from '../review/settled-checks.js';
import { mustFix } from '../review/quiet.js';
import { mergeCredentialFindings } from './credential-merge.js';

/** The gate each finding of a run came from (a gate may give its findings other ids, such as `AST_COMPLEXITY`). */
const GATE_OF = new WeakMap<Failure, string>();

/** The gate a finding came from, for a finding this runner produced; else undefined. */
export function gateOf(failure: Failure): string | undefined {
    return GATE_OF.get(failure);
}

export class GateRunner {
    private gates: Gate[] = [];

    constructor(private config: Config) {
        this.initializeGates();
    }

    private initializeGates() {
        // Retry Loop Breaker Gate - HIGHEST PRIORITY (runs first)
        if (this.config.gates.retry_loop_breaker?.enabled !== false) {
            this.gates.push(new RetryLoopBreakerGate(this.config.gates.retry_loop_breaker));
        }

        if (this.config.gates.max_file_lines) {
            this.gates.push(new FileGate({ maxLines: this.config.gates.max_file_lines }));
        }
        this.gates.push(
            new ContentGate({
                forbidTodos: !!this.config.gates.forbid_todos,
                forbidFixme: !!this.config.gates.forbid_fixme,
            })
        );
        if (this.config.gates.required_files) {
            this.gates.push(new StructureGate({ requiredFiles: this.config.gates.required_files }));
        }
        this.gates.push(new ASTGate(this.config.gates));
        this.gates.push(new DependencyGate(this.config));
        this.gates.push(new FileGuardGate(this.config.gates));
        this.gates.push(new CoverageGate(this.config.gates));

        if (this.config.gates.context?.enabled) {
            this.gates.push(new ContextGate(this.config.gates));
        }

        // Agent Team Governance Gate (for Opus 4.6 / GPT-5.3 multi-agent workflows)
        if (this.config.gates.agent_team?.enabled) {
            this.gates.push(new AgentTeamGate(this.config.gates.agent_team));
        }

        // Checkpoint Supervision Gate (for long-running GPT-5.3 coworking mode)
        if (this.config.gates.checkpoint?.enabled) {
            this.gates.push(new CheckpointGate(this.config.gates.checkpoint));
        }

        // Semantic Bugs Gate (type-aware, proven findings); on by default, `enabled: false` turns it off
        if (this.config.gates.semantic_bugs?.enabled) {
            this.gates.push(new SemanticBugsGate(this.config.gates.semantic_bugs));
        }

        // Security Patterns Gate (code-level vulnerability detection) — enabled by default since v2.15
        if (this.config.gates.security?.enabled !== false) {
            this.gates.push(new SecurityPatternsGate(this.config.gates.security));
        }

        if (this.config.gates.frontend_secret_exposure?.enabled !== false) {
            this.gates.push(new FrontendSecretExposureGate({ ...this.config.gates.frontend_secret_exposure, security_block: this.config.gates.security?.block }));
        }

        // v2.16+ AI-Native Drift Detection Gates (enabled by default)
        if (this.config.gates.duplication_drift?.enabled !== false) {
            this.gates.push(new DuplicationDriftGate(this.config.gates.duplication_drift));
        }

        if (this.config.gates.hallucinated_imports?.enabled !== false) {
            this.gates.push(new HallucinatedImportsGate(this.config.gates.hallucinated_imports));
        }

        if (this.config.gates.inconsistent_error_handling?.enabled !== false) {
            this.gates.push(new InconsistentErrorHandlingGate(this.config.gates.inconsistent_error_handling));
        }

        if (this.config.gates.context_window_artifacts?.enabled !== false) {
            this.gates.push(new ContextWindowArtifactsGate(this.config.gates.context_window_artifacts));
        }

        // v2.17+ Promise Safety Gate (async/promise AI failure modes)
        if (this.config.gates.promise_safety?.enabled !== false) {
            this.gates.push(new PromiseSafetyGate(this.config.gates.promise_safety));
        }

        // v3.1+ Extended Hallucination Detection
        if (this.config.gates.phantom_apis?.enabled !== false) {
            this.gates.push(new PhantomApisGate(this.config.gates.phantom_apis));
        }

        if (this.config.gates.deprecated_dependencies?.enabled) {
            this.gates.push(new DeprecatedDependenciesGate(this.config.gates.deprecated_dependencies));
        }

        if (this.config.gates.unindexed_reads?.enabled) {
            this.gates.push(new UnindexedReadsGate(this.config.gates.unindexed_reads));
        }

        if (this.config.gates.write_contract?.enabled !== false) {
            this.gates.push(new WriteContractGate(this.config.gates.write_contract));
        }

        if (this.config.gates.deprecated_apis?.enabled !== false) {
            this.gates.push(new DeprecatedApisGate(this.config.gates.deprecated_apis));
        }

        if (this.config.gates.test_quality?.enabled !== false) {
            this.gates.push(new TestQualityGate(this.config.gates.test_quality));
        }

        // v4.3+ Side-Effect Safety Analysis (enabled by default)
        if (this.config.gates.side_effect_analysis?.enabled !== false) {
            this.gates.push(new SideEffectAnalysisGate(this.config.gates.side_effect_analysis));
        }

        // v5.0+ Style Drift Detection (enabled by default)
        if (this.config.gates.style_drift?.enabled !== false) {
            this.gates.push(new StyleDriftGate(this.config.gates.style_drift));
        }

        // v5.0+ Logic Drift Foundation (enabled by default)
        if (this.config.gates.logic_drift?.enabled !== false) {
            this.gates.push(new LogicDriftGate(this.config.gates.logic_drift));
        }

        // Environment Alignment Gate (Should be prioritized)
        if (this.config.gates.environment?.enabled) {
            this.gates.unshift(new EnvironmentGate(this.config.gates));
        }
    }

    /**
     * Allows adding custom gates dynamically (SOLID - Open/Closed Principle)
     */
    addGate(gate: Gate) {
        this.gates.push(gate);
    }

    /**
     * `record: false` leaves no trace (no local memory, no adaptive history): a comparison run, not a review.
     * `markNotes: false` leaves findings and the summary as the gates reported them (a review decides by its own rule).
     * `strict`: every finding that is not a gate's note decides the run, advice included (`rigour check --strict`).
     */
    async run(cwd: string, patterns?: string[], deepOptions?: DeepOptions & { onProgress?: (msg: string) => void }, runOptions: RunOptions = {}): Promise<Report> {
        const start = Date.now();
        const failures: Failure[] = [];
        /** Findings of an advisory gate: listed, never deciding the run's status. */
        const notes = new Set<Failure>();
        /** A gate that crashed, a decisive gate's finding or a command of the team's that failed: never advice. */
        const decisive = new Set<Failure>();
        const summary: Record<string, Status> = {};
        const skips: Record<string, string> = {};
        const unjudged: NonNullable<Report['unjudged']> = {};
        const inapplicable: Record<string, string> = {};

        const ignore = this.config.ignore;

        // 0. Run Context Discovery
        let record;
        if (this.config.gates.context?.enabled) {
            const engine = new ContextEngine(this.config);
            record = await engine.discover(cwd);
        }

        // Create shared file cache for all gates (solves memory bloat on large repos)
        const fileCache = new FileSystemCache();

        // 1. Run internal gates
        const onProgress = deepOptions?.onProgress;
        const totalGates = this.gates.length;
        let gateIndex = 0;
        for (const gate of this.gates) {
            gateIndex++;
            try {
                onProgress?.(`  [${gateIndex}/${totalGates}] Running ${gate.id}...`);
                let skipped: string | undefined;
                const gateFailures = await gate.run({ cwd, record, ignore, patterns, fileCache, skip: reason => { skipped = reason; }, unjudged: writes => { unjudged[gate.id] = writes; }, inapplicable: reason => { inapplicable[gate.id] = reason; }, ...(runOptions.trustedRef ? { trustedRef: runOptions.trustedRef } : {}), ...(runOptions.untrusted ? { untrusted: true } : {}), ...(runOptions.configBase ? { configBase: runOptions.configBase } : {}) });
                if (gateFailures.length > 0) {
                    for (const f of gateFailures) GATE_OF.set(f, gate.id);
                    if (gate.advisory) for (const f of gateFailures) notes.add(f);
                    else if (gate.decisive) for (const f of gateFailures) decisive.add(f);
                    failures.push(...gateFailures);
                    summary[gate.id] = gate.advisory ? 'NOTE' : 'FAIL';
                } else if (skipped !== undefined) {
                    summary[gate.id] = 'SKIP';
                    skips[gate.id] = skipped;
                } else {
                    summary[gate.id] = 'PASS';
                }
            } catch (error: any) {
                Logger.error(`Gate ${gate.id} failed with error: ${error.message}`);
                summary[gate.id] = 'ERROR';
                const crashed: Failure = {
                    id: gate.id,
                    title: `Gate Error: ${gate.title}`,
                    details: error.message,
                    severity: 'medium',
                    provenance: 'traditional',
                    hint: 'There was an internal error running this gate. Check the logs.',
                };
                decisive.add(crashed);
                failures.push(crashed);
            }
        }

        // 2. Run command gates (lint, test, etc.)
        const commands = this.config.commands;
        if (commands) {
            for (const [key, cmd] of Object.entries(commands)) {
                if (!cmd) {
                    summary[key] = 'SKIP';
                    continue;
                }

                try {
                    Logger.info(`Running command gate: ${key} (${cmd})`);
                    const { bin, args } = splitCommand(cmd);
                    await execa(bin, args, { cwd });
                    summary[key] = 'PASS';
                } catch (error: any) {
                    summary[key] = 'FAIL';
                    failures.push(decisiveFailure(decisive, {
                        id: key,
                        title: `${key.toUpperCase()} Check Failed`,
                        details: error.stderr || error.stdout || error.message,
                        severity: 'medium',
                        provenance: 'traditional',
                        hint: `Fix the issues reported by \`${cmd}\`. Use rigorous standards (SOLID, DRY) in your resolution.`,
                    }));
                }
            }
        }

        // 3. Run Deep Analysis (if enabled)
        let deepStats: Report['stats']['deep'] = undefined;
        if (deepOptions?.enabled) {
            // What the checks found on the change's lines is settled: the model is told so and never reports it again.
            const deep = await runDeepAnalysis(this.config, { cwd, ignore, patterns }, { ...deepOptions, settled: [...(deepOptions.settled ?? []), ...settledChecks(onChangedLines(failures, deepOptions.focusLines))] });
            failures.push(...deep.failures);
            summary['deep-analysis'] = deep.summary;
            deepStats = deep.stats;
        }

        // Severity-weighted scoring with per-gate cap and deduplication
        // Step 1: Deduplicate — the same rule on the same file and line should not stack
        // One credential, one finding: the frontend check's copy of a hard-coded secret on the same line goes (credential-merge.ts).
        const deduped = dedupeFailures(mergeCredentialFindings(failures));
        failures.length = 0;
        failures.push(...deduped);

        // The verdict follows the review's rule (quiet.ts mustFix): advice is listed, never a FAIL. A crashed gate and a
        // failing team command always decide; a team that wants heuristics back (review.include_heuristics) gets them here too.
        const includeHeuristics = this.config.review?.include_heuristics === true;
        const decides = (f: Failure) => !notes.has(f) && (runOptions.strict === true || decisive.has(f) || includeHeuristics || mustFix(f));
        const status: RunStatus = failures.some(decides) ? 'FAIL' : 'PASS';
        if (runOptions.markNotes !== false) markNotes(failures, summary, decides);

        // Step 2: Calculate per-gate deductions with dynamic cap
        // Cap scales with number of failing gates so score doesn't floor at 0 too easily
        const uniqueFailingGates = new Set(failures.map(f => f.id || 'unknown')).size;
        const PER_GATE_CAP = uniqueFailingGates > 0 ? Math.max(5, Math.floor(80 / uniqueFailingGates)) : 30;
        const severityBreakdown: Record<string, number> = {};
        const gateDeductions = new Map<string, number>();
        for (const f of failures) {
            const sev = (f.severity || 'medium') as Severity;
            severityBreakdown[sev] = (severityBreakdown[sev] || 0) + 1;
            const weight = SEVERITY_WEIGHTS[sev] ?? 5;
            const gateId = f.id || 'unknown';
            gateDeductions.set(gateId, (gateDeductions.get(gateId) || 0) + weight);
        }

        // Step 3: Apply cap per gate and sum (max deduction capped at 90 so score never hits 0)
        let totalDeduction = 0;
        for (const [_gateId, deduction] of gateDeductions) {
            totalDeduction += Math.min(deduction, PER_GATE_CAP);
        }
        // Cap total deduction at 90 so score has a meaningful floor
        // (0 is reserved for catastrophic failures only)
        const hasCritical = failures.some(f => f.severity === 'critical');
        const maxDeduction = hasCritical ? 100 : 90;
        const score = Math.max(0, 100 - Math.min(totalDeduction, maxDeduction));

        // Two-score system: separate AI health from structural quality
        // IMPORTANT: Only ai-drift affects ai_health_score, only traditional affects structural_score.
        // Security and governance affect the overall score but NOT the sub-scores,
        // preventing security criticals from incorrectly zeroing structural_score.
        // Per-gate caps applied to sub-scores too for fairness.
        const aiGateDeductions = new Map<string, number>();
        const structuralGateDeductions = new Map<string, number>();
        const deepGateDeductions = new Map<string, number>();
        const provenanceCounts = {
            'ai-drift': 0,
            'traditional': 0,
            'security': 0,
            'governance': 0,
            'deep-analysis': 0,
        };
        for (const f of failures) {
            const sev = (f.severity || 'medium') as Severity;
            const weight = SEVERITY_WEIGHTS[sev] ?? 5;
            const prov = f.provenance || 'traditional';
            const gateId = f.id || 'unknown';
            provenanceCounts[prov] = (provenanceCounts[prov] || 0) + 1;

            switch (prov) {
                case 'ai-drift':
                    aiGateDeductions.set(gateId, (aiGateDeductions.get(gateId) || 0) + weight);
                    break;
                case 'traditional':
                    structuralGateDeductions.set(gateId, (structuralGateDeductions.get(gateId) || 0) + weight);
                    break;
                case 'deep-analysis':
                    deepGateDeductions.set(gateId, (deepGateDeductions.get(gateId) || 0) + weight);
                    break;
                case 'security':
                case 'governance':
                    break;
            }
        }

        // Apply per-gate cap to sub-scores
        let aiDeduction = 0;
        for (const [, d] of aiGateDeductions) aiDeduction += Math.min(d, PER_GATE_CAP);
        let structuralDeduction = 0;
        for (const [, d] of structuralGateDeductions) structuralDeduction += Math.min(d, PER_GATE_CAP);
        let deepDeduction = 0;
        for (const [, d] of deepGateDeductions) deepDeduction += Math.min(d, PER_GATE_CAP);

        // Persist findings + reinforce patterns in local SQLite (fire-and-forget)
        const report: Report = {
            status,
            summary,
            ...(Object.keys(skips).length ? { skips } : {}),
            ...(Object.keys(unjudged).length ? { unjudged } : {}),
            ...(Object.keys(inapplicable).length ? { inapplicable } : {}),
            failures,
            stats: {
                duration_ms: Date.now() - start,
                score,
                ai_health_score: Math.max(0, 100 - aiDeduction),
                structural_score: Math.max(0, 100 - structuralDeduction),
                ...(deepOptions?.enabled ? { code_quality_score: Math.max(0, 100 - deepDeduction) } : {}),
                severity_breakdown: severityBreakdown,
                provenance_breakdown: provenanceCounts,
                ...(deepStats ? { deep: deepStats } : {}),
            },
        };

        if (runOptions.record === false) return report;

        // Store findings + reinforce patterns in local SQLite before returning.
        // CLI commands call process.exit(), so fire-and-forget writes can be dropped.
        try {
            await persistAndReinforce(cwd, report, deepStats ? {
                deepTier: deepStats.tier,
                deepModel: deepStats.model,
            } : undefined);
        } catch {
            // Silent — local memory is advisory, never blocks scans
        }

        // v5: Record per-provenance data for adaptive thresholds + temporal drift
        try {
            const passedCount = Object.values(summary).filter(s => s === 'PASS').length;
            const failedCount = Object.values(summary).filter(s => s === 'FAIL').length;
            const provenanceData: ProvenanceRunData = {
                aiDriftFailures: provenanceCounts['ai-drift'],
                structuralFailures: provenanceCounts['traditional'],
                securityFailures: provenanceCounts['security'],
                governanceFailures: provenanceCounts['governance'],
                deepAnalysisFailures: provenanceCounts['deep-analysis'],
            };
            recordGateRun(cwd, passedCount, failedCount, failures.length, provenanceData);
        } catch {
            // Silent — adaptive history is advisory
        }

        return report;
    }
}

export interface RunOptions {
    record?: boolean;
    trustedRef?: string;
    untrusted?: boolean;
    configBase?: { ref?: string };
    markNotes?: boolean;
    strict?: boolean;
}

/** A finding that decides the run whatever its severity: recorded, then returned for the list. */
function decisiveFailure(decisive: Set<Failure>, failure: Failure): Failure {
    decisive.add(failure);
    return failure;
}

/**
 * Marks each finding that does not decide the run as a note, and a gate whose findings are all notes as NOTE in the
 * summary, so every reader of the report (the terminal, --ci, explain, MCP) lists them apart from what must be fixed.
 */
function markNotes(failures: Failure[], summary: Record<string, Status>, decides: (f: Failure) => boolean): void {
    const deciding = new Set<string>();
    for (const f of failures) {
        if (decides(f)) deciding.add(GATE_OF.get(f) ?? f.id);
        else f.note = true;
    }
    for (const f of failures) {
        const gate = GATE_OF.get(f) ?? f.id;
        if (f.note && summary[gate] === 'FAIL' && !deciding.has(gate)) summary[gate] = 'NOTE';
    }
}

/**
 * One finding per rule, file and line. The title names the rule: a learned rule shares its gate
 * id with the built-in rules, and keying on the gate alone dropped it whenever a built-in rule
 * fired on the same line.
 */
export function dedupeFailures(failures: Failure[]): Failure[] {
    const seen = new Set<string>();
    return failures.filter(f => {
        const key = `${f.id}:${f.title}:${(f.files || []).join(',')}:${f.line || 0}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

