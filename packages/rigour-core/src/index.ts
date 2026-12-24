export * from './types/index.js';
export * from './gates/runner.js';
export * from './discovery.js';
export * from './services/fix-packet-service.js';
export * from './templates/index.js';
export * from './types/fix-packet.js';
export { Gate, GateContext } from './gates/base.js';
export { RetryLoopBreakerGate } from './gates/retry-loop-breaker.js';
export { SideEffectAnalysisGate } from './gates/side-effect-analysis/index.js';
export { FrontendSecretExposureGate } from './gates/frontend-secret-exposure.js';
export { findCredentials, isCredentialFinding, SECURITY_PATTERNS_GATE, type CredentialMatch } from './gates/security-patterns.js';
export * from './utils/logger.js';
export { realPathTo } from './utils/real-path.js';
export { leaveCheckoutOffPath } from './utils/command-path.js';
export { envProxyState, proxyVariable, useEnvProxy, type EnvProxy } from './utils/env-proxy.js';
export { isOffline, offlineRefusal, OfflineRefused, refuseWhenOffline } from './utils/offline.js';
export { forgeApiOfflineRefusal, ghOfflineRefusal, githubApiOfflineRefusal, originOfflineRefusal } from './utils/github-offline.js';
export { hfEndpoint, HF_DEFAULT } from './utils/hf-endpoint.js';
export { egressPlan, type EgressLine, type EgressPlan } from './utils/egress-plan.js';
export { normalizeScopePatterns, isScoped } from './utils/scope.js';
export { diffInScope } from './review/scoped-diff.js';
export { deepAnalysisError } from './utils/deep-status.js';
export { findingSummary } from './utils/finding-text.js';
export { scratchDir } from './utils/scratch-dir.js';
export { checkoutTop, localStateDir, localStatePath, isLocalStateFile, inLocalState, isTeamSetup, sharedStateDir, excludeSharedStateDir, LOCAL_STATE_ENTRIES } from './utils/local-state.js';
export { homeFor, rigourUserDir, repoStateDir, legacyStateNote, planStateMerge, applyStateMerge, type StateMergeStep } from './utils/user-state.js';
export { locateTransformers, pruneSemanticRuntime, RETIRED_TRANSFORMERS_PACKAGE, retiredSemanticRuntimeInstalled, SEMANTIC_INSTALL_ENV, semanticRuntimeDir, semanticRuntimeInstalled, TRANSFORMERS_SPEC } from './pattern-index/semantic-runtime.js';
export { testChangeText, type TestComparison, type TestChange } from './review/verification-integrity.js';
export { ACROSS_ASK, acrossFor, acrossHeading, acrossJson, acrossLines, acrossSays, acrossRepositories, needsLook, type Across } from './across/across.js';
export { acrossForJudge } from './across/judge.js';
export { nameBesideEdit } from './across/edit.js';
export { reviewChange, toReviewFinding, type ReviewInput, type ReviewResult, type ReviewFinding } from './review/review.js';
export { typedChecksReason } from './review/typed/redundancy.js';
export { splitByChangedLines, type ChangedLineSplit } from './review/changed-lines.js';
export { sharedFile } from './utils/shared-files.js';
export { isControlFile, mergeBaseOf, readStateFile } from './review/trusted-state.js';
export { dismissFinding, dismissedKeys, findingKey, isProven, mustFix, quietSplit, shownSeverity, DISMISSED_FILE } from './review/quiet.js';
export { loadLedger, ledgerProblems, runBacktest, backtestPassed, formatBacktest, unadjudicatedTotal, LEDGER_PATH, type Ledger, type RoundResult } from './review/backtest.js';
export { comparePrompts, formatPrompts } from './review/backtest-prompts.js';
export { scaffoldLedger } from './review/backtest-init.js';
export type { CiResult, FollowUp, PrOutcome } from './outcomes/outcome.js';
export { localOutcomeMetrics, runOutcomes, type OutcomesRun } from './outcomes/run.js';
export { learningUsage } from './telemetry/learning-usage.js';
export type { OutcomeMetrics, Share } from './outcomes/metrics.js';
export { fixScope, type FixScope } from './review/fix-scope.js';
export { isGeneratedFile } from './review/generated-files.js';
export { costBucket, countUsage, doNotTrack, updateCheckOff, durationBucket, flushDailyUsage, isTelemetryEnabled, readTelemetryState, setTelemetryEnabled, shouldAskTelemetry, telemetryToken, trackUsage } from './telemetry/telemetry.js';
export { buildReviewTask, type ReviewTask, type ReviewTaskItem } from './review/review-task.js';
export { buildQualityReceipt, receiptReport, type QualityReceipt, type ReceiptGap, type ReceiptOptions } from './review/receipt.js';
export { runToolchain, type ToolResult, type ToolStatus } from './review/toolchain.js';
export { dependenciesMissing, installCommandOf, packageManagerOf, scriptCommand, type PackageManager } from './utils/package-manager.js';
export { branchFailures, mergeConflicts, staleReferences } from './review/branch-checks.js';
export { runReviewer, reviewerCapReached, reviewerBlocks, everyPoint, itemLine, defaultExec, githubReader, githubToken, type ReviewerOptions, type ReviewerResult, type ReviewerOutcome, type OpenItem } from './review/reviewer.js';
export { startBackgroundReview, backgroundReview, reviewStatus, type ReviewStatus } from './review/reviewer/background.js';
export { dismissReviewerFinding, REVIEW_DISMISSALS, reviewerInputs } from './review/reviewer/context.js';
export { goalFailures, hasCheckableGoal, parseGoal, type DoneItem, type Goal } from './goal/goal.js';
export { resolveSwitch, saveUserSwitch, SWITCHES, type ResolvedSwitch, type SwitchName, type TeamSwitch } from './switches.js';
export { hookGoalDescription, recordGoal } from './goal/hook.js';
export { resolveReviewer, saveUserReviewer, type ResolvedReviewer, type RunChoice, type UserReviewerPatch } from './review/reviewer/settings.js';
export { reviewerAvailability } from './review/reviewer/adapters.js';
export { judgeIsolation, judgesUnderProfile } from './review/reviewer/judge-isolation.js';
export { ranCodeLabel } from './review/reviewer/run-code.js';
export { branchBase, type BranchBase } from './gates/logic-drift-git-base.js';
export { acknowledgeReview, type ReviewAck, type AckResult } from './review/review-ack.js';
export { exportReviewed, readLedger, reviewedKeys, isReviewed, recordReview, REVIEWED_FILE, type LedgerEntry, type ReviewedKey, type ReviewVerdict } from './review/ledger.js';
export { exportReviewState, importReviewState, parseReviewState, type ReviewStateBundle, type ReviewStateImport } from './review/review-state.js';
export { rankChangedFunctions, scoreRisk, functionHash, findFunction, type FunctionRisk, type RiskSignals } from './deep/risk.js';
export { routeFiles, type RouterPolicy, type RouterStats } from './deep/router.js';
export { appendDeepRun, readDeepRuns, summarizeDeepRuns, type DeepRun, type DeepRunSummary } from './review/deep-runs.js';
export { learnFromReviews, type LearnFromReviewsOptions, type LearnFromReviewsResult } from './review-learning/learn-from-reviews.js';
export { sharedBotWarning, sharedTrustedBots } from './review-learning/shared-bots.js';
export { decideCompiledCheck, proposeCompiledChecks, readCompiledChecks, suspension, type CompiledCheck } from './review-learning/compiled-lessons.js';
export { ruleWriterFor } from './review/reviewer/rule-writer.js';
export { backtestLast, formatLast, scoreLast, LAST_LEDGER_PATH, type LastReport } from './review/backtest-last.js';
export { textSimilarity } from './review/reviewer/consensus.js';
export { buildRecord, recordLines, recordIntact, type ReviewRecord } from './review/reviewer/record.js';
export { readiness, type Readiness, type ReadinessInput, type ReadinessVerdict, type ReadyState } from './review/readiness.js';
export { type CoverageRow, type CoverageState } from './review/readiness-coverage.js';
export { readinessJson, readinessLine, readinessMarkdown, coverageText } from './review/readiness-render.js';
export { storedReviewerResult } from './review/reviewer/stored.js';
export { filesNamed, reachNamed } from './review-learning/lesson-reach.js';
export { readLessons, writeLessons, decideLesson, acceptSuggestedText, rewordLesson, scopeLesson, lessonState, lastDecision, takeBackable, pendingDecision, raisedAgain, quietBotCandidate, matchLessons, lessonText, lessonsPath, trustLessonsAt, type ReviewLesson, type LessonEvidence } from './review-learning/lessons.js';
export { correctionOf, lessonPrs, lessonsForDiff, lessonsSection, type LessonMode } from './review-learning/team-lessons.js';
export { exportLessons, type LessonExport } from './review-learning/lesson-export.js';
export { recordAgentWrites, recordAfterAgentCommit, captureEditOf, captureHumanEdits } from './review-learning/human-edits.js';
export { toolCallFile } from './review-learning/open-calls.js';
export { wordCorrection, wordingRequest } from './review-learning/corrections.js';
export { readAllRepoRules, readRepoRules, rulesForDiff, rulesSection, splitRules, type RepoRule } from './review-learning/repo-rules.js';
export { ruleWhere, TEAM_RULE, type RuleState, type RuleStatus } from './rules/rule-check.js';
export { howChecked } from './rules/rule-words.js';
export { callJudgment, mayAskWording, proposeWording, ruleWordingRequest, wordingAsk } from './rules/rule-wording.js';
export { readWordings } from './rules/wording-state.js';
export { answerRule, RULE_VERDICTS, type RuleAnswer } from './rules/rule-answers.js';
export { countedOverrides, overrideRule, reportedBreak, RULE_OVERRIDES, type RuleBreak, type RuleOverride } from './rules/rule-overrides.js';
export { rememberMode, RULE_MODES, type RuleMode } from './rules/rule-settings.js';
export { agentRunning } from './rules/person-state.js';
export { recordDecision, decisionOn, decidedKeys, type Decision, type DecisionKind } from './person/decisions.js';
export { allowSettings, loadCountedConfig, looserLine, type CountedConfig, type LooserSetting } from './person/counted-config.js';
export { looserNotes, takeStock, uncountedNotes } from './person/uncounted.js';
export { countedKeys } from './person/counted.js';
export { askPerson, openQuestions, questionForSession, typedAnswer, withdrawQuestion, type Question } from './person/questions.js';
export { answerQuestion } from './person/answer.js';
export { allowFiles, approvePlan, askForFiles, endIfMerged, endPlan, inEarlierPlan, planLines, previewPlan, proposePlan, someOf } from './plan/approve-plan.js';
export { finishPlan, type PlanFinish } from './plan/finish-plan.js';
export { signalPlace } from './plan/new-behaviour.js';
export { account, listBehaviours } from './plan/plan-behaviours.js';
export { nearsMark, planDiff, roundSize, sizeNotice } from './plan/plan-diff.js';
export { outsidePlan, stepOf, type Outside } from './plan/plan-guard.js';
export { behaviourLine, planMarkdown, planRecord, planText, type PlanRecord } from './plan/plan-record.js';
export { fileReminder, planReminder } from './plan/plan-remind.js';
export { changeSession, planSession } from './plan/plan-sessions.js';
export { changePlan, planInForce, planPlace, plansOf, wroteUnder, type PlanHere } from './plan/plan-store.js';
export { isOpenRule } from './rules/reviewer-rule.js';
export { briefReview, type ReviewedChange } from './brief/review-briefing.js';
export { diffFromGit, GitDiffError, type DiffSource } from './review/git-diff.js';
export { defaultBaseRef, gitSourceProblem, isGitRepository, type GitSourceOptions } from './review/git-base.js';
export { checkPrecisions, checkId, precisionOf, isMuted, readOutcomes, reportedCheck, MUTE_MIN_OUTCOMES, MUTE_BELOW, type CheckPrecision, type CheckOutcome } from './review/check-outcomes.js';
export { recordReviewOutcome, recheckOpenFindings, listResolvedFixes, removeResolvedFix, openFindingCount, listOpenFindings, type ResolvedFix, type FixCapture } from './review/agent-fixes.js';
export { appendStory, readStories, compactDiff, STORIES_FILE, type Story, type CatchStage } from './review/stories.js';
export { recordLessonsServed, recordPrCatches, recordReuseSuggested, type LessonChannel } from './review/learning-events.js';
export { keptNotes } from './brief/saved-notes.js';
export { briefKinds, briefToldText, type BriefKinds } from './brief/brief-kinds.js';
export { computeEffectiveness, readAgentEvents, appendAgentEvent, findingKeys, type AgentEvent, type ReviewEffectiveness } from './review/effectiveness.js';
export { parseDiff, changedLinesByFile } from './utils/diff.js';
export { FileScanner } from './utils/scanner.js';
export { repositoryTop } from './utils/profile.js';
export { repositoryFiles } from './utils/repository-files.js';
export * from './services/score-history.js';
export * from './hooks/index.js';
// Settings Module (Global user config at ~/.rigour/settings.json)
export {
  loadSettings,
  saveSettings,
  getSettingsPath,
  resolveDeepOptions,
  getProviderKey,
  getAgentConfig,
  getCliPreferences,
  updateProviderKey,
  removeProviderKey,
  getCursorApiKey,
  isCursorApiKeyConfigured,
  getCursorApiKeyHint,
  updateCursorApiKey,
  removeCursorApiKey,
} from './settings.js';
export type { RigourSettings, ResolvedDeepOptions, CLIDeepOptions } from './settings.js';
// Deep Analysis Pipeline (v4.0+)
export { DeepAnalysisGate } from './gates/deep-analysis.js';
export { createProvider } from './inference/index.js';
export type { InferenceProvider, DeepFinding, DeepAnalysisResult, ModelTier } from './inference/types.js';
export { MODELS, localTier } from './inference/types.js';
export { isModelCached, getModelsDir, getModelInfo, getCachedModel, ensureModel } from './inference/model-manager.js';
export { installLlamaEngine, probeBinary, managedEnginePath, LLAMA_RELEASE_TAG } from './inference/llama-engine.js';
export { SidecarProvider } from './inference/sidecar-provider.js';
export { extractFacts, factsToPromptString } from './deep/fact-extractor.js';
// Storage (SQLite Brain)
export { cleanContextCache, deadCacheRows, type CacheCleanupReport } from './storage/index.js';
export { openDatabase, isSQLiteAvailable, compactDatabase, getDatabaseSize, resetDatabase, insertScan, insertFindings, getRecentScans, getScoreTrendFromDB, getTopIssues, reinforcePattern, getStrongPatterns } from './storage/index.js';
export type { RigourDB, CompactResult } from './storage/index.js';
// Local Project Memory (hybrid intelligence — SQLite-backed per-project learning)
export { checkLocalPatterns, persistAndReinforce, getProjectStats } from './storage/index.js';
export type { ProjectStats } from './storage/index.js';
export { recordFixLessons, fixLessonSubject, fixLessonPrefix, FILES_TO_VALIDATE } from './storage/index.js';
export { recordInteractionEvidence, countInteractionEvidence, listLessons, listKnowledgeLessons, getApplicableLessons, isTrustedLesson, transitionLesson, getRepositoryId, shareMemoryLesson, queueLocalLessonsForTeam } from './storage/index.js';
export { rankMemories, rankByMeaning, memoryText, SEMANTIC_FLOOR, RECALL_LIMIT, type MemoryEntry, type MemoryScope, type RankedMemory, type Ranked } from './memory/recall.js';
export { changeNotes, memoryFile, olderNotes, readMemoryStore, savedNotes, userMemoryEnabled, type MemoryStore } from './memory/store.js';
export { approvedNotes } from './storage/approved-notes.js';
export { beginTeamFetch, fetchTeamKnowledge, lastTeamFetch, type TeamFetch } from './storage/team-fetch.js';
export type { ApplicableLessons, InteractionEvidence, LessonRecord, LessonState, LessonVisibility, LocalLessonImportOptions, LocalLessonImportResult } from './storage/index.js';
export {
  loadTeamConfiguration,
  saveTeamConfiguration,
  initializeTeamSchema,
  getTeamModeStatus,
  doctorTeamConnection,
  syncTeamOutbox,
  hasPulledTeamLessons,
  searchTeamKnowledge,
  backfillTeamEmbeddings,
  TEAM_CONFIG_PATH,
  validateTeamDatabaseUrl,
  explainTeamConnectionError,
  addToTeamList,
  originOf,
  sameRepositoryIds,
} from './storage/index.js';
export type {
  TeamConfiguration, TeamSemanticConfiguration, TeamModeStatus, TeamDoctorResult,
  SemanticKnowledgeCandidate, SemanticKnowledgeResult,
} from './storage/index.js';
// Temporal Drift Engine (v5 — cross-session trend analysis + per-provenance EWMA)
export { generateTemporalDriftReport, formatDriftSummary } from './services/temporal-drift.js';
export type { TemporalDriftReport, ProvenanceStream, MonthlyBucket, WeeklyBucket, DriftDirection } from './services/temporal-drift.js';
// Adaptive Thresholds (v5 — Z-score + per-provenance trends)
export { getProvenanceTrends, getQualityTrend } from './services/adaptive-thresholds.js';
export type { ProvenanceTrends, ProvenanceRunData } from './services/adaptive-thresholds.js';
// Incremental Cache (cross-run file change detection)
export { IncrementalCache } from './services/incremental-cache.js';
export type { IncrementalResult } from './services/incremental-cache.js';
// Terminal Renderer (rich CLI/MCP output)
export { renderScoreGauge, renderSeveritySection, renderGateGrid, renderBrainStatus, renderFullReport, renderMcpHeadline, renderFixAttribution } from './services/terminal-renderer.js';
export type { RenderOptions, GateResult } from './services/terminal-renderer.js';
export { blockingGates, noteLine, reportNotes, unjudgedLines } from './services/report-notes.js';
// Context Telemetry & 4-Layer Caching Engine
export * from './context/cache-engine.js';
export * from './context/context-session.js';
export * from './context/index-bridge.js';
export * from './context/automatic-index.js';
export * from './context/dependency-graph.js';
export * from './services/context-telemetry-service.js';
export * from './services/observed-savings.js';
export * from './services/system-health.js';
export * from './services/agent-history.js';
export * from './services/engineering-knowledge-graph.js';

export * from './firewall/index.js';
export { exportCallSites } from './semantic/sites/export.js';
export { ALL_RULES, analyzeFiles, BUILT_IN_RULES } from './semantic/engine.js';
export { exportReviewContexts, type ReviewContextExport, type ReviewContextOptions } from './deep/review-context-export.js';
export type { CallSite, HandledBy } from './semantic/sites/call-sites.js';
export { learnFromFix, learnFromFileChange, type LearnReport, type Rejection } from './semantic/learn/learn.js';
export { extractFixTrees, type FixTrees } from './semantic/learn/git-trees.js';
export { saveLearnedRule, replaceLearnedRule, loadLearnedRules, LEARNED_RULES_DIR } from './semantic/learn/store.js';
export type { LearnedRule, LearnedPattern } from './semantic/learn/types.js';
export {
    recordContextEvent,
    recordModelUsage,
    recordCheckpointMetric,
    getContextEvents,
    getModelUsages,
    getCheckpointMetrics,
} from './storage/index.js';
// Pattern Index is intentionally NOT exported here to prevent
// native dependency issues (sharp/transformers) from leaking into
// non-AI parts of the system.
// Import from @rigour-labs/core/pattern-index instead.

// Types named by the exported signatures above, so consumers can annotate what they pass and receive.
export type { ModelInfo } from './inference/types.js';
export type { HttpGet } from './inference/http-download.js';
export type { FileFacts } from './deep/fact-extractor.js';
export type { ScanRecord } from './storage/scans.js';
export type { QualityTrend } from './services/adaptive-thresholds.js';
export type { EngineOptions } from './semantic/engine.js';
export type { LearnInput } from './semantic/learn/learn.js';
export type { ContextEvent } from './storage/index.js';
export type { CachedModel } from './inference/model-manager.js';
export type { ProbeResult } from './inference/llama-engine.js';
export type { PatternRecord } from './storage/patterns.js';
export type { SemanticFinding } from './semantic/types.js';
export type { ModelUsage } from './storage/index.js';
export type { CheckpointMetric } from './storage/index.js';
export type { CursorUsageSyncOptions } from './services/cursor-usage-client.js';
export { appendTaskEvent, eventsOfKind, lastBranchEvent, readThread, taskOf, threadText, threadsDir, THREADS_DIR, type TaskEvent, type TaskEventKind, type ThreadEvent } from './task/thread.js';
export { goalMeaning, mayDeclare } from './brief/existing-code.js';
export { stems } from './brief/words.js';
export { redactDeep } from './review/reviewer/redact.js';
export { briefFile, briefingText, briefTask, buildBriefing, buildFileBriefing, fileBriefingText, shortBriefingText, BRIEFING_MAX_ITEMS, FILE_BRIEFING_MAX_ITEMS, type Briefing, type BriefingInput, type BriefingItem } from './brief/briefing.js';
export { beginHabitsLook, lookForHabits } from './habits/look.js';
export { habitHolds } from './habits/habit-lessons.js';
export { personOf } from './utils/person.js';
export { decisionRows } from './storage/team-review-decisions.js';
export { readTeamDecisionCache, type TeamDecisionCache } from './review-learning/team-decisions.js';
export { takeBackTeamMemory } from './storage/index.js';
export { teamSendStateOf, refusedChanges, type TeamSendState } from './storage/index.js';
export { readTeamAccess, decidesTeammatesCandidates, schemaNote, REAPPLY_TEAM_SCHEMA, type TeamAccess, type TeamRole } from './storage/index.js';

export { withFileLock } from './utils/file-lock.js';
