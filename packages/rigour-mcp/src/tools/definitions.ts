/**
 * MCP Tool Definitions
 *
 * Schema definitions for all Rigour MCP tools.
 * Each tool has a name, description, JSON Schema for input, and MCP annotations.
 *
 * Annotations follow the MCP spec (2025-03-26):
 *   title         — human-readable display name
 *   readOnlyHint  — true if tool only reads/computes, never writes
 *   destructiveHint — true if tool deletes or overwrites data
 *   idempotentHint  — true if repeated calls produce same result
 *   openWorldHint   — true if tool reaches outside the user's project
 *
 * @since v2.17.0 — extracted from monolithic index.ts
 * @since v3.0.0 — hooks tools added
 * @since v3.0.1 — MCP annotations added for Smithery quality compliance
 */

function cwdParam() {
    return {
        cwd: {
            type: "string" as const,
            description: "Absolute path to the project root.",
        },
    };
}

export const TOOL_DEFINITIONS = [
    // ─── Core Quality Gates ───────────────────────────────
    {
        name: "rigour_check",
        description: "Run quality gate checks on the project. MUST be called before declaring any coding task complete. By default it judges your change as the stop hook and push gate will: FAIL means something in it must be fixed. **Always show the user the headline summary from this tool's output** — it tells them what Rigour caught. If FAIL, call rigour_get_fix_packet for what to fix, with exact file:line.",
        inputSchema: {
            type: "object",
            properties: {
                ...cwdParam(),
                scope: { type: "string", enum: ["change", "repo"], description: "'change' (default): your change, as the stop hook judges it. 'repo': the whole repository, for an audit, not a fix loop." },
                files: { type: "array", items: { type: "string" }, description: "Optional file paths (relative to cwd) to limit scan scope for both deterministic and deep checks." },
                deep: { type: "string", enum: ["off", "quick", "full"], description: "Deep mode: 'off' (default), 'quick' (deep enabled with lite model), 'full' (deep enabled, combine with pro=true for full deep model)." },
                pro: { type: "boolean", description: "Use full deep model (Qwen2.5-Coder-1.5B) instead of lite (Qwen2.5-Coder-0.5B) when deep is enabled." },
                apiKey: { type: "string", description: "Optional cloud API key for deep analysis." },
                provider: { type: "string", description: "Cloud provider for deep analysis (claude, openai, gemini, groq, mistral, together, deepseek, ollama, etc.)." },
                apiBaseUrl: { type: "string", description: "Custom API base URL for self-hosted/proxy deep endpoints." },
                modelName: { type: "string", description: "Override cloud model name for deep analysis." },
            },
            required: ["cwd"],
        },
        annotations: {
            title: "Run Quality Gates",
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
        },
    },
    {
        name: "rigour_explain",
        description: "Explain WHY quality gates failed in human-readable language. Use this to understand the reasoning behind each violation before fixing. For machine-readable fix instructions, use rigour_get_fix_packet instead.",
        inputSchema: {
            type: "object",
            properties: cwdParam(),
            required: ["cwd"],
        },
        annotations: {
            title: "Explain Gate Failures",
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
        },
    },
    {
        name: "rigour_status",
        description: "Quick PASS/FAIL check with JSON-friendly output for polling current project state.",
        inputSchema: {
            type: "object",
            properties: cwdParam(),
            required: ["cwd"],
        },
        annotations: {
            title: "Quality Status",
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
        },
    },
    {
        name: "rigour_get_fix_packet",
        description: "After rigour_check FAILs: your change's must-fix items (they block you), then optional notes, paged, each with file:line and the fix. Stay in your change unless a must-fix item names a file. Page with next_offset; re-run rigour_check.",
        inputSchema: {
            type: "object",
            properties: {
                ...cwdParam(),
                offset: { type: "integer", minimum: 0, description: "Zero-based violation offset. Start at 0, then use the next offset in the response." },
                limit: { type: "integer", minimum: 1, maximum: 10, description: "Violations per page (default 5, maximum 10)." },
            },
            required: ["cwd"],
        },
        annotations: {
            title: "Get Fix Packet",
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
        },
    },
    {
        name: "rigour_list_gates",
        description: "Lists all configured quality gates and their thresholds for the current project.",
        inputSchema: {
            type: "object",
            properties: cwdParam(),
            required: ["cwd"],
        },
        annotations: {
            title: "List Quality Gates",
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
        },
    },
    {
        name: "rigour_get_config",
        description: "Returns the current Rigour configuration (rigour.yml) for agent reasoning.",
        inputSchema: {
            type: "object",
            properties: cwdParam(),
            required: ["cwd"],
        },
        annotations: {
            title: "Get Configuration",
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
        },
    },
    {
        name: "rigour_mcp_get_settings",
        description: "Get Rigour MCP runtime settings for this repository (mcp-settings.json in Rigour's local state, .git/rigour/).",
        inputSchema: {
            type: "object",
            properties: cwdParam(),
            required: ["cwd"],
        },
        annotations: {
            title: "Get MCP Settings",
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
        },
    },
    {
        name: "rigour_mcp_set_settings",
        description: "Set Rigour MCP runtime settings for this repository. Currently supports deep_default_mode: off | quick | full.",
        inputSchema: {
            type: "object",
            properties: {
                ...cwdParam(),
                deep_default_mode: {
                    type: "string",
                    enum: ["off", "quick", "full"],
                    description: "Default deep mode applied to rigour_check when deep is not passed.",
                },
            },
            required: ["cwd", "deep_default_mode"],
        },
        annotations: {
            title: "Set MCP Settings",
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
        },
    },

    // ─── Memory Persistence ───────────────────────────────
    {
        name: "rigour_remember",
        description: "Store an instruction or convention to remember across sessions. Provide 'key' (short snake_case) and 'value' (the full text). scope: 'repo' (default, this repository), 'user' (all your repositories), or 'team' (this repository, and shared as a team candidate that teammates' agents receive once a person promotes it). Values containing credentials are refused.",
        inputSchema: {
            type: "object",
            properties: {
                ...cwdParam(),
                key: { type: "string", description: "A short snake_case identifier for this memory, e.g. 'api_response_format', 'naming_convention', 'testing_strategy'. This is used to retrieve the memory later." },
                value: { type: "string", description: "The full instruction or convention text to persist. This is the content that will be recalled in future sessions." },
                scope: { type: "string", enum: ["repo", "user", "team"], description: "Where the memory applies. Default: repo." },
            },
            required: ["cwd", "key", "value"],
        },
        annotations: {
            title: "Store Memory",
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
        },
    },
    {
        name: "rigour_brief",
        description: "Before writing: with goal, the team's rules, lessons and settled points for the task, code that exists already, notes agents saved, the repo's build and test commands and its git history (max 10, cited); with only files, the word on each file you will edit. A [must] you break blocks at review.",
        inputSchema: {
            type: "object",
            properties: {
                ...cwdParam(),
                goal: { type: "string", description: "What the task is for: the request or the ticket summary." },
                files: { type: "array", items: { type: "string" }, description: "Optional. Files the task will touch." },
            },
            required: ["cwd"],
        },
        annotations: {
            title: "Brief Before Writing",
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
        },
    },
    {
        name: "rigour_recall",
        description: "Load stored conventions. At the START of a task, call it with 'query' describing the task to get the few memories that match by meaning, plus promoted team knowledge when team mode is on. With 'key' it returns that memory; with neither, every repository and user memory.",
        inputSchema: {
            type: "object",
            properties: {
                ...cwdParam(),
                key: { type: "string", description: "Optional. Key of specific memory to retrieve." },
                query: { type: "string", description: "Optional. What you are about to do, e.g. 'add retry to the payments client'. Returns the closest memories by meaning." },
            },
            required: ["cwd"],
        },
        annotations: {
            title: "Recall Memory",
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
        },
    },
    {
        name: "rigour_forget",
        description: "Remove a stored memory by key.",
        inputSchema: {
            type: "object",
            properties: {
                ...cwdParam(),
                key: { type: "string", description: "Key of the memory to remove." },
                scope: { type: "string", enum: ["repo", "user"], description: "Which memory to remove it from. Default: repo." },
            },
            required: ["cwd", "key"],
        },
        annotations: {
            title: "Delete Memory",
            readOnlyHint: false,
            destructiveHint: true,
            idempotentHint: true,
            openWorldHint: false,
        },
    },

    // ─── Pattern Intelligence ─────────────────────────────
    {
        name: "rigour_check_pattern",
        description: "CALL THIS BEFORE creating any new function, component, hook, or class. Checks if it already exists in the codebase (prevents duplication), checks for known security vulnerabilities, and BLOCKS writes to protected paths (.github/, CI/CD configs, rigour.yml). Always pass the target file path.",
        inputSchema: {
            type: "object",
            properties: {
                ...cwdParam(),
                name: { type: "string", description: "The name of the function, class, or component you want to create." },
                type: { type: "string", description: "The type of pattern (e.g., 'function', 'component', 'hook', 'type')." },
                intent: { type: "string", description: "What the code is for (e.g., 'format dates', 'user authentication')." },
                signature: { type: "string", description: "Optional. The signature you plan to write, e.g. '(items: T[], size: number) => T[][]'. Matches existing code by shape, not only by name." },
                keywords: { type: "array", items: { type: "string" }, description: "Optional. Words for what it does, e.g. ['retry', 'backoff']." },
                code: { type: "string", description: "Optional. The code you have drafted. Finds the same code already in the codebase under any name, also with its variables renamed." },
                file: { type: "string", description: "Target file path (relative to cwd) where the code will be written. Its extension says the language of `code`. Used to enforce protected path rules — writes to .github/, rigour.yml, etc. will be BLOCKED." },
            },
            required: ["cwd", "name"],
        },
        annotations: {
            title: "Check Pattern Exists",
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
        },
    },
    {
        name: "rigour_security_audit",
        description: "Runs a live security audit (CVE check) on the project dependencies.",
        inputSchema: {
            type: "object",
            properties: cwdParam(),
            required: ["cwd"],
        },
        annotations: {
            title: "Security Audit",
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: true,
        },
    },

    // ─── Execution & Supervision ──────────────────────────
    {
        name: "rigour_run",
        description: "Execute an allowlisted command after a human approves it in Governance Studio. Open rigour studio in the same checkout before calling.",
        inputSchema: {
            type: "object",
            properties: {
                ...cwdParam(),
                command: { type: "string", description: "The command to run (e.g., 'npm test', 'pytest')." },
                silent: { type: "boolean", description: "If true, hides the command output from the agent." },
            },
            required: ["cwd", "command"],
        },
        annotations: {
            title: "Run Command",
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: false,
            openWorldHint: false,
        },
    },
    {
        name: "rigour_run_supervised",
        description: "Run an allowlisted command after a human approves it in Governance Studio. Open rigour studio in the same checkout before calling. Checks quality gates after each successful command and returns a fix packet if gates still fail at the retry limit.",
        inputSchema: {
            type: "object",
            properties: {
                ...cwdParam(),
                command: { type: "string", description: "The allowlisted command to run (e.g., 'npm test')." },
                maxRetries: { type: "number", description: "Maximum retry iterations (default: 3)." },
                dryRun: { type: "boolean", description: "If true, skips the command after approval and runs the quality gates." },
            },
            required: ["cwd", "command"],
        },
        annotations: {
            title: "Supervised Execution",
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: false,
            openWorldHint: false,
        },
    },

    // ─── Multi-Agent Governance (v2.14+) ──────────────────
    {
        name: "rigour_agent_register",
        description: "Register an agent in a multi-agent session. Use this at the START of agent execution to claim task scope and enable cross-agent conflict detection. Required for Agent Team Governance.",
        inputSchema: {
            type: "object",
            properties: {
                ...cwdParam(),
                agentId: { type: "string", description: "Unique identifier for this agent (e.g., 'agent-a', 'opus-frontend')." },
                taskScope: { type: "array", items: { type: "string" }, description: "Glob patterns defining the files/directories this agent will work on (e.g., ['src/api/**', 'tests/api/**'])." },
            },
            required: ["cwd", "agentId", "taskScope"],
        },
        annotations: {
            title: "Register Agent",
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
        },
    },
    {
        name: "rigour_checkpoint",
        description: "Record a quality checkpoint during long-running agent execution. Use periodically (every 15-30 min) to enable drift detection, quality monitoring, and compact subagent handoffs. Triggers incremental pattern index refresh when filesChanged is provided. Essential for GPT-5.3 coworking mode — call BEFORE rigour_handoff to compress context under 2K tokens.",
        inputSchema: {
            type: "object",
            properties: {
                ...cwdParam(),
                progressPct: { type: "number", description: "Estimated progress percentage (0-100)." },
                filesChanged: { type: "array", items: { type: "string" }, description: "List of files modified since last checkpoint. Triggers incremental index refresh." },
                summary: { type: "string", description: "Brief description of work done since last checkpoint." },
                qualityScore: { type: "number", description: "Self-assessed quality score (0-100). Be honest - artificially high scores trigger drift detection." },
                agentId: { type: "string", description: "Optional agent ID for checkpoint packet binding." },
                taskId: { type: "string", description: "Optional task ID for checkpoint metrics." },
            },
            required: ["cwd", "progressPct", "summary", "qualityScore"],
        },
        annotations: {
            title: "Record Checkpoint",
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: false,
            openWorldHint: false,
        },
    },
    {
        name: "rigour_handoff",
        description: "Handoff task to another agent in a multi-agent workflow. Use when delegating a subtask or completing your scope. Enables verified handoff governance.",
        inputSchema: {
            type: "object",
            properties: {
                ...cwdParam(),
                fromAgentId: { type: "string", description: "ID of the agent initiating the handoff." },
                toAgentId: { type: "string", description: "ID of the agent receiving the handoff." },
                taskDescription: { type: "string", description: "Description of the task being handed off." },
                filesInScope: { type: "array", items: { type: "string" }, description: "Files relevant to the handoff." },
                context: { type: "string", description: "Additional context for the receiving agent." },
            },
            required: ["cwd", "fromAgentId", "toAgentId", "taskDescription"],
        },
        annotations: {
            title: "Handoff Task",
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: false,
            openWorldHint: false,
        },
    },
    {
        name: "rigour_agent_deregister",
        description: "Deregister an agent from the multi-agent session. Use when an agent completes its work or needs to release its scope for another agent.",
        inputSchema: {
            type: "object",
            properties: {
                ...cwdParam(),
                agentId: { type: "string", description: "ID of the agent to deregister." },
            },
            required: ["cwd", "agentId"],
        },
        annotations: {
            title: "Deregister Agent",
            readOnlyHint: false,
            destructiveHint: true,
            idempotentHint: true,
            openWorldHint: false,
        },
    },
    {
        name: "rigour_handoff_accept",
        description: "Accept a pending handoff by handoff ID or discover it by exact task ID (for example when resuming a ticket in a fresh chat). If multiple eligible handoffs match, ask the user to choose.",
        inputSchema: {
            type: "object",
            properties: {
                ...cwdParam(),
                handoffId: { type: "string", description: "ID of the handoff to accept.", minLength: 1 },
                taskId: { type: "string", description: "Exact task ID used when creating the handoff.", minLength: 1 },
                agentId: { type: "string", description: "ID of the accepting agent (must match toAgentId in the handoff)." },
            },
            required: ["cwd", "agentId"],
            oneOf: [{ required: ["handoffId"] }, { required: ["taskId"] }],
        },
        annotations: {
            title: "Accept Handoff",
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
        },
    },

    // ─── Real-Time Hooks + DLP ───────────────
    {
        name: "rigour_hooks_check",
        description: "Run the fast hook checker on specific files. Same checks that run inside IDE hooks (Claude, Cursor, Cline, Windsurf). Catches: hardcoded secrets, hallucinated imports, command injection, file size. Completes in <100ms. NEW: Pass 'text' param for DLP mode — scans user input for credentials (AWS keys, API tokens, database URLs, private keys, JWTs) before agent processing.",
        inputSchema: {
            type: "object",
            properties: {
                ...cwdParam(),
                files: { type: "array", items: { type: "string" }, description: "List of file paths (relative to cwd) to check." },
                timeout: { type: "number", description: "Optional timeout in milliseconds (default: 5000)." },
                text: { type: "string", description: "Text to scan for credentials (DLP mode). When provided, scans text instead of files. Use this to validate user input before agent processing." },
                agent: { type: "string", description: "Agent name for DLP audit trail (e.g., 'claude', 'cursor'). Only used in DLP mode." },
            },
            required: ["cwd"],
        },
        annotations: {
            title: "Fast Hook Check + DLP",
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
        },
    },
    {
        name: "rigour_hooks_init",
        description: "Generate hook configs for AI coding tools (Claude, Cursor, Cline, Windsurf). Installs real-time quality checks and non-blocking DLP credential warnings by default. Pass dlp=false to disable DLP hooks only.",
        inputSchema: {
            type: "object",
            properties: {
                ...cwdParam(),
                tool: { type: "string", description: "Target tool: 'claude', 'cursor', 'cline', or 'windsurf'." },
                force: { type: "boolean", description: "Overwrite existing hook files (default: false)." },
                dryRun: { type: "boolean", description: "Preview changes without writing files (default: false)." },
                dlp: { type: "boolean", description: "Generate DLP hooks for pre-input credential warnings (default: true). Set false to skip DLP hooks." },
            },
            required: ["cwd", "tool"],
        },
        annotations: {
            title: "Install IDE Hooks + DLP",
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
        },
    },

    // ─── Deep Analysis (v4.0+) ──────────────────────────────
    {
        name: "rigour_check_deep",
        description: "Run quality gates WITH deep LLM-powered analysis. Three-step pipeline: AST extracts facts → LLM interprets → AST verifies. Local-first by default (Qwen2.5-Coder-0.5B lite sidecar), or bring your own API key for any cloud provider.",
        inputSchema: {
            type: "object",
            properties: {
                ...cwdParam(),
                pro: { type: "boolean", description: "Use full deep model (Qwen2.5-Coder-1.5B) instead of default lite model (Qwen2.5-Coder-0.5B)." },
                apiKey: { type: "string", description: "API key for cloud LLM provider. If provided, uses cloud instead of local sidecar." },
                provider: { type: "string", description: "Cloud provider name (e.g., 'claude', 'openai', 'gemini', 'groq', 'mistral', 'together', 'fireworks', 'deepseek', 'perplexity', 'ollama', 'lmstudio'). Default: 'claude' when apiKey is provided." },
                apiBaseUrl: { type: "string", description: "Custom API base URL for self-hosted or proxy endpoints." },
                modelName: { type: "string", description: "Override the default model name for the chosen provider." },
            },
            required: ["cwd"],
        },
        annotations: {
            title: "Deep Analysis",
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
        },
    },
    {
        name: "rigour_deep_stats",
        description: "Get deep analysis statistics from SQLite storage. Returns recent scan scores, top issues, and score trends for a repository.",
        inputSchema: {
            type: "object",
            properties: {
                ...cwdParam(),
                limit: { type: "number", description: "Number of recent scans to return (default: 10)." },
            },
            required: ["cwd"],
        },
        annotations: {
            title: "Deep Analysis Stats",
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
        },
    },

    // ─── Code Review ──────────────────────────────────────
    {
        name: "rigour_review",
        description: "Review the change you just made before calling it done: runs Rigour's gates and keeps only findings on changed lines, each with file, line and a suggested fix. With no diff it reads your uncommitted work from git (new files included); pass base to review the whole branch (e.g. 'main'). Same verdict as `rigour review` in CI.",
        inputSchema: {
            type: "object",
            properties: {
                ...cwdParam(),
                base: { type: "string", description: "Review this branch against a base ref instead of uncommitted work, e.g. 'main'." },
                diff: { type: "string", description: "A unified diff to review instead of reading git. Rarely needed." },
                files: { type: "array", items: { type: "string" }, description: "Review exactly these files instead of the ones the change touches." },
                mode: { type: "string", enum: ["gates", "agent"], description: "\"agent\": also return review_task, the risky changed functions for you to review yourself, with what to check in each. No model is called by Rigour." },
            },
            required: ["cwd"],
        },
        annotations: {
            title: "Review Change",
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
        },
    },

    {
        name: "rigour_reviewer_verdict",
        description: "What the model reviewer last decided for this branch: the items to fix (with id, file:line, consequence and evidence), which mode ran, and whether the verdict is for the current commit. Read-only: never runs a model, never dismisses.",
        inputSchema: {
            type: "object",
            properties: { ...cwdParam() },
            required: ["cwd"],
        },
        annotations: {
            title: "Reviewer Verdict",
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
        },
    },
    {
        name: "rigour_review_ack",
        description: "Record that you reviewed a function from rigour_review's review_task: verdict \"fixed\" (you fixed a defect) or \"no_issue\", with a note saying what you checked. Covers the function's current code only; editing it later puts it back in the task.",
        inputSchema: {
            type: "object",
            properties: {
                ...cwdParam(),
                file: { type: "string", description: "Repository-relative path, as in review_task." },
                function: { type: "string", description: "Function name, as in review_task." },
                verdict: { type: "string", enum: ["fixed", "no_issue"] },
                note: { type: "string", description: "What you checked, e.g. 'callers pass a non-empty cursor; upsert conflict key matches the unique index'." },
            },
            required: ["cwd", "file", "function", "verdict", "note"],
        },
        annotations: {
            title: "Acknowledge Review",
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
        },
    },

    // ─── Context Telemetry & Cost Efficiency ───────────────
    {
        name: "rigour_context_stats",
        description: "Returns context retrieval efficiency, candidate tokens vs returned tokens, potential avoided tokens, cache hit rate, and repeated reads prevented.",
        inputSchema: {
            type: "object",
            properties: {
                ...cwdParam(),
                taskId: { type: "string", description: "Optional Task ID (e.g. 'CTP-142') to filter statistics." },
            },
            required: ["cwd"],
        },
        annotations: {
            title: "Context Stats",
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
        },
    },
    {
        name: "rigour_task_cost",
        description: "Rigour's estimate of the context and cost its scoped reads avoided for a task, beside any model usage recorded for it.",
        inputSchema: {
            type: "object",
            properties: {
                ...cwdParam(),
                taskId: { type: "string", description: "Optional Task ID (e.g. 'CTP-142') to filter cost stats." },
            },
            required: ["cwd"],
        },
        annotations: {
            title: "Task Cost Breakdown",
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
        },
    },
    {
        name: "rigour_cache_stats",
        description: "Returns detailed performance stats across all 4 cache layers (exact hits, semantic hits, partial hits, misses, hit rate, tokens served from cache).",
        inputSchema: {
            type: "object",
            properties: {
                ...cwdParam(),
            },
            required: ["cwd"],
        },
        annotations: {
            title: "Cache Efficiency Stats",
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
        },
    },
    {
        name: "rigour_context_explain",
        description: "Audits why specific files/services were included or excluded, cache hit/miss status, invalidation reasons, and prior agent requests.",
        inputSchema: {
            type: "object",
            properties: {
                ...cwdParam(),
                target: { type: "string", description: "File path, service name, or query term to explain." },
                taskId: { type: "string", description: "Optional Task ID to restrict audit trace." },
            },
            required: ["cwd", "target"],
        },
        annotations: {
            title: "Context Explainability Audit",
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
        },
    },

    // ─── Pattern Index & Scoped Context ──────────────────
    {
        name: "rigour_index",
        description: "Build or update the Rigour pattern index (.git/rigour/patterns.json). CALL THIS when the index is missing or stale — before rigour_context_scope or rigour_check_pattern. One AST pass extracts functions, classes, routes, and signatures for reuse, embedded locally so rigour_check_pattern can match by intent; semantic=false skips the embeddings.",
        inputSchema: {
            type: "object",
            properties: {
                ...cwdParam(),
                semantic: { type: "boolean", description: "Embed patterns so an intent can find them (local Transformers.js model). Default: true; false records an explicit opt-out." },
                force: { type: "boolean", description: "Force a full rebuild instead of incremental update. Default: false." },
                output: { type: "string", description: "Custom path for the index file." },
            },
            required: ["cwd"],
        },
        annotations: {
            title: "Build Pattern Index",
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
        },
    },
    {
        name: "rigour_context_scope",
        description: "CALL THIS BEFORE reading source files. Returns a minimal editScope (3-10 files) with signatures from the pattern index instead of full file bodies. Uses semantic search when embeddings are available. If index is missing, instructs to call rigour_index first. Highest-impact token saver in the Rigour protocol.",
        inputSchema: {
            type: "object",
            properties: {
                ...cwdParam(),
                query: { type: "string", description: "Natural-language description of what you need to work on (e.g. 'add priority field to task service')." },
                limit: { type: "number", description: "Maximum number of pattern matches to return (default: 10)." },
                taskId: { type: "string", description: "Optional task ID for context telemetry attribution." },
                agentId: { type: "string", description: "Optional agent ID for context telemetry attribution." },
            },
            required: ["cwd", "query"],
        },
        annotations: {
            title: "Scoped Context Retrieval",
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
        },
    },
];
