/**
 * Execution & Supervision Tool Handlers
 *
 * Handlers for: rigour_run, rigour_run_supervised
 * Agent Transaction Firewall: fail-closed arbitration + typed commands.
 */
import {
    GateRunner,
    Report,
    FixPacketService,
    runTypedCommand,
    evaluateTypedCommand,
    issueArbitrationToken,
    repositoryTop,
} from "@rigour-labs/core";
import type { Config } from "@rigour-labs/core";
import { pollArbitration } from './arbitration-poll.js';
import { logStudioEvent } from '../utils/config.js';
import { notifyProgress } from '../utils/notifications.js';

type ToolResult = { content: { type: string; text: string }[]; isError?: boolean };

const APPROVAL_TIMEOUT_MS = 60_000;

function executionError(text: string): ToolResult {
    return { content: [{ type: "text", text }], isError: true };
}

async function requireHumanApproval(
    cwd: string,
    command: string,
    requestId: string,
    tool: string,
    signal?: AbortSignal,
): Promise<ToolResult | null> {
    signal?.throwIfAborted();
    const arbitrationToken = await issueArbitrationToken(cwd, requestId, APPROVAL_TIMEOUT_MS, command);
    const recorded = await logStudioEvent(cwd, {
        type: "interception_requested",
        requestId,
        tool,
        command,
    });

    if (!recorded) return executionError(`❌ COMMAND DENIED: Could not record an approval request for "${command}" in ${cwd}.`);

    notifyProgress("notice", `Approve "${command}" within 60s in Governance Studio for ${cwd} (rigour studio).`);
    const decision = await pollArbitration(cwd, requestId, arbitrationToken, APPROVAL_TIMEOUT_MS, signal);

    if (decision === 'approve') return null;

    await logStudioEvent(cwd, {
        type: "firewall_deny",
        requestId,
        tool: "human_arbitration",
        decision: decision ?? 'timeout-deny',
        reason: decision === 'reject' ? 'Human rejected' : 'Arbitration timed out (fail-closed)',
    });
    return {
        content: [{
            type: "text",
            text: decision === 'reject'
                ? `❌ COMMAND REJECTED BY GOVERNOR: The execution of "${command}" was blocked by a human operator in the Governance Studio.`
                : `❌ COMMAND DENIED (fail-closed): No human approval within 60s for "${command}". Open Governance Studio for ${cwd} (rigour studio) before retrying.`,
        }],
        isError: true,
    };
}

export async function handleRun(cwd: string, command: string, requestId: string, signal?: AbortSignal): Promise<ToolResult> {
    const studioCwd = repositoryTop(cwd) ?? cwd;
    const typed = evaluateTypedCommand(command);
    await logStudioEvent(studioCwd, {
        type: "firewall_precheck",
        requestId,
        tool: "rigour_run",
        command,
        firewallDecision: typed.decision,
        firewallReason: typed.reason,
        ruleId: typed.ruleId,
    });

    if (typed.decision !== 'allow') {
        await logStudioEvent(studioCwd, {
            type: "firewall_deny",
            requestId,
            tool: "rigour_run",
            decision: typed.decision,
            reason: typed.reason,
            ruleId: typed.ruleId,
        });
        return {
            content: [{
                type: "text",
                text: `❌ FIREWALL DENY (${typed.ruleId}): ${typed.reason}\nCommand: ${command}`,
            }],
            isError: true,
        };
    }

    const denied = await requireHumanApproval(studioCwd, command, requestId, "rigour_run", signal);
    if (denied) return denied;

    try {
        const { stdout, stderr } = await runTypedCommand(command, cwd, undefined, signal);
        return {
            content: [{ type: "text", text: `✅ COMMAND EXECUTED (Approved by Governor):\n\nSTDOUT:\n${stdout}\n\nSTDERR:\n${stderr}` }],
        };
    } catch (e: any) {
        return {
            content: [{ type: "text", text: `❌ COMMAND FAILED:\n\n${e.message}` }],
            isError: true,
        };
    }
}

export async function handleRunSupervised(opts: {
    runner: GateRunner;
    cwd: string;
    command: string;
    maxRetries: number;
    dryRun: boolean;
    requestId: string;
    config?: Config;
    signal?: AbortSignal;
}): Promise<ToolResult> {
    const { runner, cwd, command, maxRetries, dryRun, requestId, config, signal } = opts;
    const studioCwd = repositoryTop(cwd) ?? cwd;
    const typed = evaluateTypedCommand(command);
    if (typed.decision !== 'allow') {
        await logStudioEvent(studioCwd, {
            type: "firewall_deny",
            requestId,
            tool: "rigour_run_supervised",
            decision: typed.decision,
            reason: typed.reason,
            ruleId: typed.ruleId,
        });
        return {
            content: [{
                type: "text",
                text: `❌ FIREWALL DENY (${typed.ruleId}): ${typed.reason}\nCommand: ${command}`,
            }],
            isError: true,
        };
    }

    const denied = await requireHumanApproval(studioCwd, command, requestId, "rigour_run_supervised", signal);
    if (denied) return denied;

    let iteration = 0;
    let lastReport: Report | null = null;
    let commandFailed = false;
    let result: ToolResult | null = null;
    const iterations: { iteration: number; status: string; failures: number; failedGates: string[] }[] = [];

    await logStudioEvent(studioCwd, {
        type: "supervisor_started",
        requestId,
        command,
        maxRetries,
        dryRun,
    });

    notifyProgress("info", `Supervisor started: ${command} (max ${maxRetries} retries)`);

    while (iteration < maxRetries) {
        signal?.throwIfAborted();
        iteration++;
        notifyProgress("info", `Supervisor iteration ${iteration}/${maxRetries}...`);

        if (!dryRun) {
            try {
                await runTypedCommand(command, cwd, undefined, signal);
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                commandFailed = true;
                result = executionError(`❌ SUPERVISOR MODE: Command failed on iteration ${iteration}\n\n${message}`);
                notifyProgress("error", `Supervisor command failed on iteration ${iteration}`);
                break;
            }
        } else {
            console.error(`[RIGOUR] Iteration ${iteration} (DRY RUN - skipping command execution)`);
        }

        signal?.throwIfAborted();
        lastReport = await runner.run(cwd);
        const failedGateIds = [...new Set(lastReport.failures.map(f => f.id))];
        iterations.push({
            iteration,
            status: lastReport.status,
            failures: lastReport.failures.length,
            failedGates: failedGateIds,
        });

        await logStudioEvent(studioCwd, {
            type: "supervisor_iteration",
            requestId,
            iteration,
            status: lastReport.status,
            failures: lastReport.failures.length,
            failedGates: failedGateIds,
        });

        if (lastReport.status === "PASS") {
            notifyProgress("info", `Supervisor PASSED on iteration ${iteration} \u2014 Score: ${lastReport.stats.score ?? '?'}/100`);
            const score = lastReport.stats.score !== undefined ? ` | Score: ${lastReport.stats.score}/100` : '';
            result = {
                content: [{
                    type: "text",
                    text: `✅ SUPERVISOR MODE: PASSED on iteration ${iteration}/${maxRetries}${score}\n\nIterations:\n${formatIterationHistory(iterations)}\n\nAll quality gates have been satisfied.`,
                }],
            };
            break;
        }

        if (iteration >= maxRetries) {
            notifyProgress("error", `Supervisor FAILED after ${iteration} iterations \u2014 ${lastReport.failures.length} violations remain`);
            let fixPacketText: string;
            if (config) {
                const fixPacketService = new FixPacketService();
                const fixPacket = fixPacketService.generate(lastReport, config);
                fixPacketText = formatFixPacketForSupervisor(fixPacket);
            } else {
                fixPacketText = lastReport.failures.map((f, i) => {
                    const sevTag = `[${(f.severity || 'medium').toUpperCase()}]`;
                    return `${i + 1}. ${sevTag} [${f.id}] ${f.title}: ${f.details}${f.files?.length ? ` (${f.files.join(', ')})` : ''}`;
                }).join('\n');
            }

            result = {
                content: [{
                    type: "text",
                    text: `❌ SUPERVISOR MODE: FAILED after ${iteration} iterations\n\nIterations:\n${formatIterationHistory(iterations)}\n\n${fixPacketText}`,
                }],
                isError: true,
            };
        }
    }

    await logStudioEvent(studioCwd, {
        type: "supervisor_completed",
        requestId,
        finalStatus: commandFailed ? "FAIL" : lastReport?.status || "UNKNOWN",
        totalIterations: iteration,
    });

    return result!;
}

function formatIterationHistory(iterations: { iteration: number; status: string; failures: number; failedGates: string[] }[]): string {
    return iterations.map(i => {
        const gates = i.failedGates.length > 0 ? ` [${i.failedGates.join(', ')}]` : '';
        return `  ${i.iteration}. ${i.status} (${i.failures} failures)${gates}`;
    }).join('\n');
}

function formatFixPacketForSupervisor(fixPacket: any): string {
    const lines: string[] = [];
    lines.push(`FINAL FIX PACKET (${fixPacket.violations.length} violations across gates: ${fixPacket.failed_gates.join(', ')})`);
    lines.push('');

    fixPacket.violations.forEach((v: any, i: number) => {
        const sevTag = `[${(v.severity || 'medium').toUpperCase()}]`;
        lines.push(`${i + 1}. ${sevTag} [${v.id}] ${v.title}`);
        lines.push(`   PROBLEM: ${v.details}`);
        if (v.locations?.length > 0) {
            const locs = v.locations.map((l: any) => l.line ? `${l.file}:${l.line}` : l.file);
            lines.push(`   WHERE: ${locs.join(', ')}`);
        } else if (v.files?.length > 0) {
            lines.push(`   FILES: ${v.files.join(', ')}`);
        }
        if (v.instructions?.length > 0) {
            lines.push(`   FIX: ${v.instructions[0]}`);
        }
    });

    if (fixPacket.verification?.commands?.length > 0) {
        lines.push('');
        lines.push('VERIFICATION COMMANDS (run after fixing):');
        fixPacket.verification.commands.forEach((c: any) => {
            lines.push(`  $ ${c.cmd}  — ${c.purpose}`);
        });
    }

    if (fixPacket.constraints?.allowed_scope?.length > 0) {
        lines.push('');
        lines.push(`ALLOWED SCOPE: ${fixPacket.constraints.allowed_scope.join(', ')}`);
    }

    return lines.join('\n');
}
