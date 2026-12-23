/** What the hook installer and the hook commands share: the agents, the options, and a file to write. */

export type HookTool = 'claude' | 'codex' | 'cursor' | 'cline' | 'windsurf';

export interface HooksOptions {
    tool?: string;
    dryRun?: boolean;
    force?: boolean;
    block?: boolean;
    /** Also generate DLP pre-input warning hooks */
    dlp?: boolean;
    /** Also brief the agent for each task and file (Claude Code, Codex, Cursor). Off unless asked. */
    brief?: boolean;
    /** Warnings and the push gate's line only: `rigour setup --team` says itself what it wrote. */
    quiet?: boolean;
}

export interface HooksCheckOptions {
    files?: string;
    stdin?: boolean;
    block?: boolean;
    timeout?: string;
    /** Run in DLP mode: scan text for credentials instead of checking files */
    mode?: 'check' | 'dlp';
    /** Agent name for audit trail (DLP mode) */
    agent?: string;
    /** Record last DLP warning detections as learned false positives (hook feedback) */
    dlpAllowLast?: boolean;
    /** DLP mode before an edit: also give the team's word on the file, the first time the session edits it (one process for both). */
    brief?: boolean;
}

export interface GeneratedFile {
    path: string;
    content: string;
    executable?: boolean;
    description: string;
}

export interface CheckerCommandSpec {
    command: string;
    args: string[];
}
