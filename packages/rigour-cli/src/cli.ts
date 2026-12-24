#!/usr/bin/env node
import fs from 'fs';
import path from 'path';
import { Command, Option } from 'commander';
import { initCommand } from './commands/init.js';
import { allowCommand, writtenByRigour } from './commands/settings-person.js';
import { checkCommand } from './commands/check.js';
import { scanCommand } from './commands/scan.js';
import { explainCommand } from './commands/explain.js';
import { runLoop } from './commands/run.js';
import { guideCommand } from './commands/guide.js';
import { setupCommand } from './commands/setup.js';
import { setupGithubCommand } from './commands/setup-github.js';
import { setupGitlabCommand } from './commands/setup-gitlab.js';
import { indexCommand } from './commands/index.js';
import { studioCommand } from './commands/studio.js';
import { exportAuditCommand } from './commands/export-audit.js';
import { demoCommand } from './commands/demo.js';
import { hooksInitCommand, hooksCheckCommand } from './commands/hooks.js';
import { hooksRunCommand } from './commands/hooks-run.js';
import { hooksStopCommand } from './commands/hooks-stop.js';
import { answerCommand } from './commands/answer.js';
import { backtestCommand, backtestInitCommand } from './commands/backtest.js';
import { threadCommand } from './commands/thread.js';
import { outcomesCommand } from './commands/outcomes.js';
import { briefCommand, briefFileArgumentRefusal, hooksBriefCommand, hooksBriefFileCommand } from './commands/brief.js';
import { hooksPushCommand, pushHookOutput } from './commands/hooks-push.js';
import { hooksReviewBackgroundCommand } from './commands/hooks-review-background.js';
import { gitPushGateCommand, selfTestCommandFor, selfTestGitPushHook } from './commands/hooks-git.js';
import { profileAddCommand, profileListCommand, profileWhichCommand } from './commands/profile.js';
import { uninstallCommand } from './commands/uninstall.js';
import { settingsShowCommand, settingsSetKeyCommand, settingsRemoveKeyCommand, settingsSetCommand, settingsGetCommand, settingsResetCommand, settingsPathCommand } from './commands/settings.js';
import { doctorCommand } from './commands/doctor.js';
import { brainCommand } from './commands/brain.js';
import { deepStatsCommand } from './commands/deep-stats.js';
import { deepCommand } from './commands/deep.js';
import { reviewCommand } from './commands/review.js';
import { reviewStatsCommand } from './commands/review-stats.js';
import { reviewAckCommand, reviewExportCommand, reviewImportCommand, reviewTaskCommand } from './commands/review-task.js';
import { reviewPostCommand } from './commands/review-post.js';
import { learnReviewsCommand } from './commands/learn-reviews.js';
import { dismissCommand } from './commands/dismiss.js';
import { rulesAnswerCommand, rulesCommand, rulesSetCommand, rulesWordCommand } from './commands/rules.js';
import { precisionCommand } from './commands/precision.js';
import { telemetryCommand } from './commands/telemetry.js';
import { defaultBaseRef, durationBucket, flushDailyUsage, trackUsage, useEnvProxy } from '@rigour-labs/core';
import { exportTrainingSitesCommand } from './commands/export-training-sites.js';
import { scanRulesCommand } from './commands/scan-rules.js';
import { exportReviewContextCommand } from './commands/export-review-context.js';
import { checkPatternCommand } from './commands/check-pattern.js';
import { learnCommand } from './commands/learn.js';
import { securityAuditCommand } from './commands/security-audit.js';
import { createFirewallCommand } from './commands/firewall.js';
import { createPlanCommand } from './commands/plan.js';
import { teamCommand } from './commands/team.js';
import { createSkillsCommand } from './commands/skills.js';
import { checkForUpdates } from './utils/version.js';
import { getCliVersion } from './utils/cli-version.js';
import { hookStdin, leaveToCursorsOwn, runOnlyIfEnabled } from './commands/hook-input.js';
import { ownFileListOrExit, ownPathsOrExit } from './commands/own-paths.js';
import { configureHelp, isBareInvocation, TAGLINE, welcomeText } from './cli-help.js';
import { reportUncaught } from './cli-error.js';
import chalk from 'chalk';

const CLI_VERSION = getCliVersion();
process.env.RIGOUR_CLI_VERSION ??= CLI_VERSION;
// Rigour's own calls (update check, downloads, the API judge, telemetry) go through HTTPS_PROXY where Node can (env-proxy.ts).
useEnvProxy();

const program = new Command();

program.addCommand(indexCommand);
program.addCommand(studioCommand);
program.addCommand(brainCommand);
program.addCommand(deepStatsCommand);
program.addCommand(deepCommand);
program.addCommand(teamCommand);
program.addCommand(createSkillsCommand());
program.addCommand(createFirewallCommand());
program.addCommand(createPlanCommand());

program
    .name('rigour')
    .description(TAGLINE)
    .version(CLI_VERSION)
    .addHelpText('before', chalk.bold.cyan(`
   ____  _                               
  / __ \\(_)____ ___  __  __ _____        
 / /_/ // // __ \`/ / / / / // ___/        
/ _, _// // /_/ // /_/ / / // /            
/_/ |_|/_/ \\__, / \\__,_/_/ /_/             
          /____/                         
    `));

program
    .command('init')
    .description('Write rigour.yml and the agent hooks into this repository from a template (rigour setup --team runs it; start with rigour setup)')
    .option('-p, --preset <name>', 'Project preset (ui, api, infra, data, healthcare, fintech, government)')
    .option('--paradigm <name>', 'Coding paradigm (oop, functional, minimal)')
    .option('--ide <names>', 'Agents to set up: claude, cursor, cline, windsurf or all, comma-separated. Default: the ones this repository shows signs of')
    .option('--dry-run', 'Show detected configuration without writing files')
    .option('--explain', 'Show detection markers for roles and paradigms')
    .option('-f, --force', 'Force re-initialization, overwriting existing rigour.yml')
    .addHelpText('after', `
Examples:
  $ rigour init                            # Auto-discover role & paradigm
  $ rigour init --preset api --explain     # Force API role and show why
  $ rigour init --preset healthcare        # HIPAA-compliant quality gates
  $ rigour init --preset fintech           # SOC2/PCI-DSS quality gates
  $ rigour init --preset government        # FedRAMP/NIST quality gates
  $ rigour init --ide claude,cursor        # Hooks and MCP for these agents only
    `)
    .action(async (options: any) => {
        const run = () => initCommand(process.cwd(), options);
        // A new rigour.yml is Rigour's own template; one written over the team's is judged like any other change to it.
        await (fs.existsSync(path.join(process.cwd(), 'rigour.yml')) ? run() : writtenByRigour(process.cwd(), run));
    });

program
    .command('check')
    .description('Run every check on the whole repository, not only a change; exit 1 only for what rigour review would block (advice never fails)')
    .argument('[files...]', 'Specific files or directories to check')
    .option('--ci', 'CI mode (minimal output, non-zero exit on fail)')
    .option('--json', 'Output report in JSON format')
    .option('-i, --interactive', 'Run in interactive mode with rich output')
    .option('-c, --config <path>', 'Path to custom rigour.yml configuration')
    .option('--deep', 'Enable deep LLM-powered analysis (local lite model, 500MB one-time download)')
    .option('--pro', 'Use full deep model for analysis (Qwen2.5-Coder-1.5B, 900MB)')
    .option('--max', 'Use the strongest local model (Qwen2.5-Coder-7B, 4.7GB; 16GB RAM)')
    .option('--model-path <gguf>', 'Run a local GGUF instead of the published model (to evaluate a fine-tune)')
    .option('-k, --api-key <key>', 'Use cloud API key instead of local model (BYOK)')
    .option('--provider <name>', 'Cloud provider: claude, openai, gemini, groq, mistral, together, deepseek, ollama, or any OpenAI-compatible')
    .option('--api-base-url <url>', 'Custom API base URL (for self-hosted or proxy endpoints)')
    .option('--model-name <name>', 'Override cloud model name')
    .option('--agents <count>', 'Number of parallel agents for deep scan (cloud-only, default: 1)', '1')
    .option('--no-cache', 'Force full scan even if no files changed')
    .option('--strict', 'Fail on every finding, advice included (by default only what rigour review would block fails the check)')
    .addHelpText('after', `
Examples:
  $ rigour check                                          # AST only. Instant. Free.
  $ rigour check --deep                                   # AST + local LLM (lite, 500MB one-time)
  $ rigour check --deep --pro                             # AST + full deep model (900MB)
  $ rigour check --deep -k sk-ant-xxx                     # AST + Claude API (BYOK)
  $ rigour check --deep -k gsk_xxx --provider groq        # Use Groq
  $ rigour check --deep -k xxx --provider ollama          # Use local Ollama
  $ rigour check --deep -k xxx --provider custom --api-base-url http://my-server/v1  # Any endpoint
  $ rigour check ./src --deep                             # Deep on specific directory
  $ rigour check --ci                                     # CI environment
    `)
    .action(async (files: string[], options: any) => {
        await checkCommand(process.cwd(), ownPathsOrExit(process.cwd(), files), options);
    });

program
    .command('scan')
    .description('Scan the whole repository with no setup: the stack is detected, and rigour.yml is used when there is one')
    .argument('[files...]', 'Specific files or directories to scan')
    .option('--ci', 'CI mode (minimal output, non-zero exit on fail)')
    .option('--json', 'Output report in JSON format')
    .option('-c, --config <path>', 'Path to custom rigour.yml configuration (optional)')
    .option('--deep', 'Enable deep LLM-powered analysis (local lite model, 500MB one-time download)')
    .option('--pro', 'Use full deep model for analysis (Qwen2.5-Coder-1.5B, 900MB)')
    .option('--max', 'Use the strongest local model (Qwen2.5-Coder-7B, 4.7GB; 16GB RAM)')
    .option('--model-path <gguf>', 'Run a local GGUF instead of the published model (to evaluate a fine-tune)')
    .option('-k, --api-key <key>', 'Use cloud API key instead of local model (BYOK)')
    .option('--provider <name>', 'Cloud provider: claude, openai, gemini, groq, mistral, together, deepseek, ollama')
    .option('--api-base-url <url>', 'Custom API base URL')
    .option('--model-name <name>', 'Override cloud model name')
    .option('--agents <count>', 'Number of parallel agents for deep scan (cloud-only)', '1')
    .addHelpText('after', `
Examples:
  $ rigour scan                                     # Zero-config AST scan
  $ rigour scan --deep                              # Zero-config + local LLM deep analysis
  $ rigour scan --deep --pro                        # Zero-config + larger local model
  $ rigour scan --deep -k sk-ant-xxx                # Zero-config + Claude API
  $ rigour scan --deep --provider groq -k gsk_xxx   # Zero-config + Groq
  $ rigour scan ./src --deep                        # Deep scan specific directory
  $ rigour scan --json                              # Machine-readable output
  $ rigour scan --ci                                # CI-friendly output
    `)
    .action(async (files: string[], options: any) => {
        await scanCommand(process.cwd(), ownPathsOrExit(process.cwd(), files), options);
    });

program
    .command('explain')
    .description('Explain the last rigour check report: what to fix first, and what is only advice')
    .addHelpText('after', `
Examples:
  $ rigour explain                     # Get a human-readable violation summary
    `)
    .action(async () => {
        await explainCommand(process.cwd());
    });

program
    .command('run')
    .description('Run an agent command in a loop until rigour check passes')
    .argument('[command...]', 'The agent command to run (e.g., cursor-agent ...)')
    .option('-c, --max-cycles <number>', 'Maximum number of loop iterations', '3')
    .option('--fail-fast', 'Abort loop immediately on first gate failure')
    .addHelpText('after', `
Examples:
  $ rigour run -- claude "fix issues"   # Loop Claude until PASS
  $ rigour run -c 5 -- cursor-agent     # Run Cursor agent for up to 5 cycles
    `)
    .action(async (args: string[], options: any) => {
        await runLoop(process.cwd(), args, {
            iterations: parseInt(options.maxCycles),
            failFast: !!options.failFast
        });
    });

program
    .command('export-audit')
    .description('Generate a compliance audit package from the last check')
    .option('-f, --format <type>', 'Output format: json or md', 'json')
    .option('-o, --output <path>', 'Custom output file path')
    .option('--run', 'Run a fresh rigour check before exporting')
    .addHelpText('after', `
Examples:
  $ rigour export-audit                      # Export JSON audit package
  $ rigour export-audit --format md          # Export Markdown report
  $ rigour export-audit --run                # Run check first, then export
  $ rigour export-audit -o audit.json        # Custom output path
    `)
    .action(async (options: any) => {
        await exportAuditCommand(process.cwd(), options);
    });

program
    .command('demo')
    .description('Run a short demo on a sample project: the brief before an agent writes, the review of its change, and a rule rigour learn takes from the fix')
    .option('--cinematic', 'Screen-recording mode: typed narration, the agent writing line by line, the edit hook\'s per-file brief')
    .option('--hooks', 'Also show the brief Claude Code\'s edit hook gives before the agent\'s first edit of a file')
    .option('--speed <speed>', 'Pacing: fast, normal, slow (default: normal)', 'normal')
    .option('--repo <url>', 'Clone a real GitHub repository and run the brief and the review on a change the demo writes there')
    .option('--keep', 'Keep the sample project (or the clone) afterwards and print where it is; by default the demo removes it')
    .addHelpText('after', `
Examples:
  $ rigour demo                                              # Setup, brief, review, learn on a sample project
  $ rigour demo --cinematic                                  # Screen-recording optimized, about 30 seconds
  $ rigour demo --cinematic --speed slow                     # Slower pacing for presentations
  $ rigour demo --repo https://github.com/fastapi/fastapi    # Brief and review on a clone of a real repository
  $ rigour demo --hooks                                      # Include the edit hook's per-file brief
  $ rigour demo --keep                                       # Keep the sample project afterwards to look around
  $ npx @rigour-labs/cli demo                                # Try without installing
    `)
    .action(async (options: any) => {
        await demoCommand({
            cinematic: !!options.cinematic,
            hooks: !!options.hooks,
            speed: options.speed || 'normal',
            repo: options.repo,
            keep: !!options.keep,
        });
    });

program
    .command('guide')
    .description('The first commands to run, in order')
    .action(async () => {
        await guideCommand();
    });

program
    .command('setup')
    .description('Set up Rigour here and check it works. Personal by default: agent hooks once per machine, this repository switched on inside .git, nothing in your working tree. --team commits it to the repository. rigour uninstall takes it out')
    .option('--team', 'Commit Rigour to this repository (rigour.yml, project hooks, .mcp.json) so everyone who clones gets it. Default: personal, nothing in your working tree')
    .option('--instructions', 'With --team: also write AGENTS.md, and a one-line CLAUDE.md that imports it, where the project has none')
    .option('--semantic', 'Install semantic search (about 250 MB, once per machine) without asking: a script or an agent installs it only with this flag')
    .option('--no-semantic', 'Do not install semantic search, now or in a later setup on this machine (recall and pattern matching then use keywords)')
    .option('--no-brief', 'Do not brief the agent with the team\'s rules and lessons (on by default: at the prompt that starts each task, and on the first edit of each file)')
    .option('--report-only', 'A team\'s first week: the edit check, the stop review and the push gate (git\'s pre-push hook too) say what they would block and block nothing. A real credential is still refused. With --team, for everyone (rigour.yml)')
    .option('--block', 'Make the gates block again after --report-only')
    .option('--github', "Write Rigour's GitHub workflows instead: review on each pull request, learn on merge, a nightly outcomes sweep (docs/CI.md)")
    .option('--gitlab', "Write Rigour's GitLab merge request jobs instead (.gitlab/rigour.yml, docs/GITLAB.md)")
    .option('--open-pr', 'With --github: commit them on a new branch off the default branch and open a pull request (needs gh); the working tree is left alone')
    .option('--enforce', 'With --github or --gitlab: the review fails the job on FAIL or ERROR, reviewing with --independent (a required check)')
    .option('--check-run', 'With --github: post findings as a check run with annotations instead of inline comments')
    .option('--close-threads', 'With --github: close a comment thread once its finding is gone, in a job of its own with the contents: write GitHub asks for')
    .option('--on-request', 'With --github: a "/rigour review" comment by someone who may write to the repository reviews the pull request again, whole')
    .option('--reviewer <judge>', "With --github or --gitlab: run the full reviewer on each pull request, by claude (a Claude plan's token or an API key as a secret) or api (review.reviewer.api)")
    .option('--rigour-version <version>', 'With --github or --gitlab: the exact @rigour-labs/cli version to pin (default: the installed one)')
    .option('--force', 'With --github or --gitlab: replace a workflow file that is already there')
    .option('--install-scripts', "With --github: run the project's install scripts in the review job (off by default: a pull request's own script would run before the review and could change what it reports)")
    .action(async (options: { semantic?: boolean; team?: boolean; instructions?: boolean; brief?: boolean; reportOnly?: boolean; block?: boolean; github?: boolean; gitlab?: boolean; openPr?: boolean; enforce?: boolean; checkRun?: boolean; closeThreads?: boolean; onRequest?: boolean; reviewer?: string; rigourVersion?: string; force?: boolean; installScripts?: boolean }) => {
        if (options.github) process.exit(await setupGithubCommand(process.cwd(), options));
        if (options.gitlab) process.exit(setupGitlabCommand(process.cwd(), options));
        if (options.reportOnly && options.block) {
            console.error('Choose one: --report-only or --block.');
            process.exit(2);
        }
        process.exitCode = await setupCommand(process.cwd(), options);
    });

program
    .command('doctor')
    .description('Check that Rigour is wired up and firing here, and that the install is healthy')
    .option('--clean-cache', 'Remove context-cache rows Rigour no longer reads, and shrink the database when the disk has room')
    .option('--merge-state', 'Merge what a home ending in .rigour from before 6.11.1 left over into the live state directory (a dry run; add --yes)')
    .option('--yes', 'With --merge-state: do it')
    .action(async (options: { cleanCache?: boolean; mergeState?: boolean; yes?: boolean }) => {
        // Any failed check (a ✘ line) exits 1, so a script sees what a person reads.
        if (await doctorCommand(options)) process.exitCode = 1;
    });

program
    .command('review')
    .description('Review your change before you push: what must be fixed on the lines it touched (uncommitted work, or the branch with --base)')
    .option('--json', 'Output report in JSON format (total_failures also counts advisory and out-of-change findings: count what must be fixed with filtered_failures, or failures.length)')
    .option('--ci', 'CI mode (minimal output)')
    .option('--github-summary', 'Bounded, privacy-safe Markdown summary for GitHub Actions')
    .option('-c, --config <path>', 'Path to custom rigour.yml configuration')
    .option('--diff <path>', 'Path to a diff file (else stdin, else taken from git)')
    .option('--base <ref>', 'Review this branch against a base ref, e.g. main (a pull request)')
    .option('--files <paths>', 'Review only these of the changed files, comma separated (default: every changed file); with --base too. The model reviewer (--reviewer) still reads the whole change')
    .option('--deep', 'Enable deep LLM-powered analysis')
    .option('--pro', 'Use full deep model for analysis')
    .option('--max', 'Use the strongest local model (Qwen2.5-Coder-7B, 4.7GB; 16GB RAM)')
    .option('--model-path <gguf>', 'Run a local GGUF instead of the published model (to evaluate a fine-tune)')
    .option('--pr-body <path>', 'File with the PR description, read by --max and cloud review (default: the GitHub Actions pull request)')
    .option('--goal', 'Check the change against the goal its PR description declares (Scope, Out of scope, Done when), whatever your settings say')
    .option('--no-goal', 'Do not check the change against its PR description for this run (a team that requires it refuses this)')
    .option('--independent', 'Trust nothing the change wrote, for an enforcing check: review every risky function whatever agents recorded as reviewed, and with --base read dismissals, check outcomes and rigour.yml from the base')
    .option('--diff-tests', 'Run changed exported functions before and after the change and report behaviour changes (vitest/jest packages; needs --max or -k)')
    .option('-k, --api-key <key>', 'Cloud API key for deep analysis')
    .option('--provider <name>', 'Cloud provider for deep analysis')
    .option('--api-base-url <url>', 'Custom API base URL')
    .option('--model-name <name>', 'Override cloud model name')
    .option('--reviewer', 'Then run the reviewer (your coding agent CLI, read-only, no key): every point of every human review checked against the code, what a fix left behind, every read traced, then new findings')
    .option('--full', 'With --reviewer: two vendors, verdicts merged. Run it before asking a person to review')
    .option('--single', 'With --reviewer: one judge for this run, whatever your settings say (a team floor still applies)')
    .addOption(new Option('--panel').hideHelp())
    .addOption(new Option('--no-panel').hideHelp())
    .addOption(new Option('--orchestrator').hideHelp())
    .addOption(new Option('--no-orchestrator').hideHelp())
    .option('--blind', 'With --reviewer: review the change alone, with no pull request lookup, description or human reviews (no GitHub CLI needed; also RIGOUR_REVIEWER_BLIND=1)')
    .option('--context-file <path>', 'With --reviewer: a file of facts for every judge (CI results, a ticket, production numbers): background, never evidence')
    .option('--related <dir>', 'With --reviewer: a checkout of a related repository every judge may read, never write (repeat it for more)', (dir: string, dirs: string[] = []) => [...dirs, dir])
    .option('--mcp <path>', 'With --reviewer: a file naming MCP servers and, for each, the read-only tools every judge may call')
    .option('--find-everything', 'With --reviewer: report every real point with its tier, however small; none of them blocks, you decide')
    .option('--status', 'What the background reviewer has done for this branch: running, last verdict, open items')
    .option('--all', 'Show every finding, not the first five, and the readiness table: what was verified, check by check')
    .option('--notes', 'List the notes that never block')
    .option('--receipt', 'Show the receipt of agent reviews even before agents have reviewed anything here')
    .option('--scope [pr]', "In a fix round: the files changed since the latest human review that no point of it cited (the branch's pull request unless one is named)")
    .option('--scope-review <id>', 'With --scope: measure from this review instead of the latest')
    .addHelpText('after', `
Examples:
  $ rigour review                                      # Uncommitted changes, taken from git
  $ rigour review --base main --json                   # This branch against main (a PR), JSON
  $ rigour review --base origin/main --github-summary  # GitHub job summary for a PR
  $ git diff | rigour review --ci                      # Any diff on stdin
  $ rigour review --diff changes.patch --deep          # A diff file, with deep analysis

Tip: Use in CI to gate only lines you changed — faster than full rigour check on large repos.
    `)
    .action(async (options: any) => {
        await reviewCommand(process.cwd(), { ...options, files: ownFileListOrExit(process.cwd(), options.files) });
    });

program
    .command('review-task')
    .description('The risky changed functions to review before the PR, and what to check in each (no model needed)')
    .option('--base <ref>', 'This branch against a base ref instead of uncommitted work')
    .option('--json', 'Output as JSON')
    .option('-c, --config <path>', 'Path to custom rigour.yml configuration')
    .action(async (options: any) => {
        await reviewTaskCommand(process.cwd(), options);
    });

program
    .command('review-ack <file> <function>')
    .description('Record that you reviewed a function from review-task (covers its current code only)')
    .requiredOption('--verdict <verdict>', 'fixed or no_issue')
    .requiredOption('--note <note>', 'What you checked')
    .action((file: string, fn: string, options: any) => {
        reviewAckCommand(process.cwd(), file, fn, options);
    });

program
    .command('review-export')
    .description('Write .rigour/reviewed.json (hashes and verdicts only) so the PR bot skips what was reviewed before the PR')
    .option('--bundle <file>', 'Instead: write the acks and the reviewer\'s last verdict on this branch to one file, for a clone that will be thrown away (rigour review-import reads it back)')
    .action(async (options: { bundle?: string }) => {
        await reviewExportCommand(process.cwd(), options);
    });

program
    .command('review-import <file>')
    .description('Read back what rigour review-export --bundle saved: acks (matched by each function\'s content hash) and, on the same branch, the reviewer\'s last verdict')
    .option('--if-present', 'A missing file is not an error (the first run on a pull request)')
    .action(async (file: string, options: { ifPresent?: boolean }) => {
        process.exit(await reviewImportCommand(process.cwd(), file, options));
    });

program
    .command('review-post')
    .description('Post a `rigour review --json` report on the pull request (GitHub Actions, GitLab CI): a few inline comments and one summary')
    .option('--report <path>', 'The JSON report from rigour review --json')
    .option('--max-comments <n>', 'Inline comments at most (default 2)', '2')
    .option('--as <how>', 'comments (default): a few inline comments; check-run: every finding as an annotation on one check run (needs checks: write). The summary comment is posted either way')
    .option('--close-threads', 'Instead of posting: close the conversations review-post answered as fixed and could not close (needs contents: write)')
    .option('--blocking', 'With --as check-run: FAIL and ERROR conclude failure, for a required check (default: neutral)')
    .action(async (options: any) => {
        await reviewPostCommand(options);
    });

program
    .command('telemetry [action]')
    .description('Anonymous usage telemetry: on, off, or status (default). Every field is listed in TELEMETRY.md')
    .action((action: string | undefined) => {
        telemetryCommand(action);
    });

program
    .command('dismiss <key>')
    .description('Mark a finding as not a bug, a check\'s or the reviewer\'s: it never blocks again here (kept in .rigour/dismissed.json and .rigour/dismissed-review-items.json: commit them to share in a team setup; a personal setup keeps them on this machine)')
    .requiredOption('--reason <reason>', 'Why it is not a bug')
    .action(async (key: string, options: any) => {
        await dismissCommand(process.cwd(), key, options);
    });

program
    .command('allow [settings...]')
    .description('For a person: let this checkout go by a rigour.yml setting that lets more through than your team\'s copy does. Without one, lists what waits')
    .action(async (settings: string[]) => {
        await allowCommand(process.cwd(), settings);
    });

const rules = program
    .command('rules')
    .description('The rules your team wrote (AGENTS.md, CLAUDE.md, REVIEW.md, Cursor rules): what breaking each does, and how it gets checked')
    .option('--json', 'Output as JSON')
    .action((options: any) => {
        rulesCommand(process.cwd(), options);
    });

rules
    .command('set <id> <mode>')
    .description('What breaking a rule does: stop, warn, off, or default (what its wording says). Written to rigour.yml; letting more through asks a person at the terminal')
    .option('--create', 'Create rigour.yml when there is none: this makes it the team\'s setup')
    .action(async (id: string, mode: string, options: any) => {
        await rulesSetCommand(process.cwd(), id, mode, options);
    });

rules
    .command('answer <id>')
    .description('For the agent: answer a rule Rigour asked about at the finish. Shown as the agent\'s own word, never as a check')
    .requiredOption('--verdict <verdict>', 'kept, broken or not-applicable')
    .option('--quote <line>', 'A line of the change, copied exactly, that shows it')
    .requiredOption('--note <note>', 'What you checked, or why the rule does not apply')
    .action((id: string, options: any) => {
        rulesAnswerCommand(process.cwd(), id, options);
    });

rules
    .command('word <id>')
    .description('For the agent: word a rule that names no file or code so that a change can be held to it. A person is shown both wordings and says yes or no. Without an option, says what to do')
    .option('--as <wording>', 'The rule, reworded to name a file, a folder or a function in backticks; - reads it from standard input')
    .option('--judgment <why>', 'No file or code could settle this rule: say why, and it is not asked about again')
    .action(async (id: string, options: any) => {
        rulesWordCommand(process.cwd(), id, options.as === '-' ? { ...options, as: await hookStdin() } : options);
    });

program
    .command('precision')
    .description('How this repository treats each check: findings fixed vs dismissed, and which advisory checks are muted')
    .option('--json', 'Output as JSON')
    .action((options: any) => {
        precisionCommand(process.cwd(), options);
    });

program
    .command('review-stats')
    .description('How well the agent review loop works here: reviews, findings resolved, stop checks (local event log)')
    .option('--json', 'Output as JSON')
    .action((options: any) => {
        reviewStatsCommand(process.cwd(), options);
    });

program
    .command('export-training-sites')
    .description('Export awaited call sites as JSON lines, for training Rigour\'s models')
    .argument('[files...]', 'Files to export (default: tracked, non-test source files)')
    .action((files: string[]) => {
        exportTrainingSitesCommand(process.cwd(), files ?? []);
    });

program
    .command('export-review-context')
    .description('Print the prompt the max tier reviews for each changed file, as JSON lines, for evaluating the review')
    .requiredOption('--diff <path>', 'Unified diff of the change')
    .option('--pr-body <path>', 'File with the PR description')
    .action(async (options: { diff: string; prBody?: string }) => {
        await exportReviewContextCommand(process.cwd(), options);
    });

program
    .command('scan-rules')
    .description('Run the semantic rules only and print their findings as JSON lines, for validating rules')
    .argument('[files...]', 'Files to scan (default: tracked, non-test source files)')
    .option('--rules <ids>', 'Comma-separated rule ids (default: all built-in rules)')
    .action((files: string[], options: { rules?: string }) => {
        scanRulesCommand(process.cwd(), files ?? [], options);
    });

program
    .command('check-pattern')
    .description('Check if a pattern already exists, is stale, or has security issues')
    .requiredOption('-n, --name <name>', 'Name of the function, class, or component to create')
    .option('-t, --type <type>', 'Pattern type (function, component, hook, class)')
    .option('-i, --intent <intent>', 'What the code is for (e.g., "format dates", "import lodash")')
    .option('-f, --file <path>', 'The file it is or will be in; code written there already is looked for under any name')
    .option('--json', 'Output report in JSON format')
    .addHelpText('after', `
Examples:
  $ rigour check-pattern --name useDebounce --type hook             # Check before creating hook
  $ rigour check-pattern --name formatDate --type function --json   # JSON output
  $ rigour check-pattern --name lodash --intent "import lodash"     # Checks CVEs too
    `)
    .action(async (options: any) => {
        await checkPatternCommand(process.cwd(), options);
    });

program
    .command('learn-reviews')
    .description("Learn this repository's review lessons on evidence (what later happened to the code, people's decisions), so agents and judges get them")
    .option('--since <date>', 'Only PRs merged on or after this date (ISO)')
    .option('--until <date>', 'Only PRs merged before this date (ISO); with --pr, only reviews posted before it')
    .option('--pr <n>', 'Learn from this one pull request, open or merged, as it stood at --until (or now)')
    .option('--limit <n>', 'Merged PRs to read at most', '100')
    .option('--rules', "Write each newly promoted lesson as the rule behind it, with the team's reviewer CLI (counts toward review.reviewer.max_usd_per_day)")
    .option('--list', 'List the lessons learned so far')
    .option('--include-bots', 'With --list: also list candidates only review bots raised (hidden by default)')
    .option('--export <file>', "Write what the team knows to one file for a review on GitHub, the team database's decisions included and no one's name (docs/CI.md)")
    .option('--own', 'With --export: only what this repository taught, nothing from the team database (for a public repository)')
    .option('--promote <id>', 'Accept a candidate as a lesson (recorded as your decision)')
    .option('--reject <id>', 'Reject a candidate or lesson: the judges are told this team decided against it')
    .option('--not-a-rule <id>', 'Drop a candidate that is a one-off for its pull request, not a practice either way: never served, the judges are told nothing')
    .option('--take-back <id>', 'Take back the last decision on a lesson (promote, reject or not a rule): a candidate again; the decision stays in its history')
    .option('--why <text>', 'Why, recorded with --promote, --reject, --not-a-rule or --take-back')
    .option('--scope <id>', 'Set how far a lesson reaches, with --to: its file, its folder, the files you name, or every change (a team standard); recorded as your decision')
    .option('--to <reach>', 'With --scope: file, folder or repo, or a folder or glob (src/orders, "src/orders/**/*.ts")')
    .option('--use-wording <id>', 'Take the corrected wording a newer version suggests for a lesson you decided, or, with --as, say any lesson in your own words (the old wording is kept as evidence)')
    .option('--word <key>', 'For the agent: word a person\'s correction of its work as the rule behind it, with --as; the person is asked before it is a lesson')
    .option('--as <rule>', 'With --word: the rule, one sentence. With --use-wording: your own words for the lesson')
    .option('--compile', 'Propose a deterministic check for each verified lesson a template fits, and list the compiled checks')
    .option('--approve-check <id>', 'Approve a compiled check: it runs on every review (a note unless gates.compiled_lessons.block)')
    .option('--withdraw-check <id>', 'Take a compiled check back: it stops running')
    .option('--json', 'Output as JSON')
    .action(async (options: any) => {
        await learnReviewsCommand(process.cwd(), options);
    });

program
    .command('learn [commit]')
    .description('Learn a rule from a fix, so the same bug is caught next time (no model, no network)')
    .option('--before <file>', 'The file before the fix (with --after, instead of a commit)')
    .option('--after <file>', 'The file after the fix')
    .option('--agent-fixes', 'Learn from fixes agents made to Rigour findings (captured by rigour_review and the stop hook)')
    .option('--max-hits <n>', 'Reject a rule that fires on more than n other places in the repository as it was at the fix', '3')
    .option('--dry-run', 'Report what would be learned without saving rules')
    .option('--block', 'Save the rules as blocking: a finding stops a review and a push (default: they advise)')
    .option('--within <dir>', 'Folder the rules apply to, relative to the repository; . for all of it (default: the whole repository for a call matched by its declaration, else the package where the fix happened)')
    .option('--json', 'Output the report as JSON')
    .addHelpText('after', `
A rule is kept only if it fires on the code before the fix, is silent on the
fixed code, and fires on at most --max-hits other places in the repository as
it was at the fix. Where it fires in the code as it is now is listed to review,
and never rejects it. A call matched by the declaration it resolves to is
guarded in the whole repository when that holds at the fix; a call matched by
name, and one that fires too often repository-wide, in the package where the
fix happened (the nearest folder with a package.json, else the file's top-level
folder); --within picks the folder. Learning the same fix again replaces its
rule. Kept rules are saved to .rigour/rules/ and run by the semantic-bugs gate.
They advise until you make them block (--block, or set "blocking": true in the
rule file).

Examples:
  $ rigour learn a1b2c3d                              # Learn from a fix commit
  $ rigour learn --before old/http.ts --after src/http.ts
  $ rigour learn a1b2c3d --dry-run --json
  $ rigour learn a1b2c3d --within . --block           # Whole repository, blocking
  $ rigour learn --agent-fixes                        # Fixes agents made to Rigour findings
    `)
    .action(async (commit: string | undefined, options: any) => {
        await learnCommand(process.cwd(), commit, options);
    });

program
    .command('security-audit')
    .description('Run a CVE security audit on project dependencies')
    .option('--json', 'Output report in JSON format')
    .option('--ci', 'CI mode (minimal output)')
    .addHelpText('after', `
Examples:
  $ rigour security-audit                 # Human-readable security report
  $ rigour security-audit --json          # Machine-readable JSON
  $ rigour security-audit --ci            # CI pipeline integration
    `)
    .action(async (options: any) => {
        await securityAuditCommand(process.cwd(), options);
    });

const IF_ENABLED = 'Run only in a repository rigour setup switched on, from the agent\'s project directory; elsewhere exit 0 and print nothing (the personal install\'s machine hooks)';

const hooksCmd = program
    .command('hooks')
    .description('The agent and git hooks rigour setup installs: what each hook runs, plus init and selftest')
    .addHelpText('after', `
DLP false-positive learning:
  When a hook warns about your prompt incorrectly, teach Rigour once:
  $ rigour hooks check --dlp-allow-last

  Learned patterns are stored per-project in .git/rigour/dlp-feedback.json (this machine only).
  Real secrets (provider API keys, AWS keys) are never learned away.

Examples:
  $ rigour hooks init --tool cursor
  $ rigour hooks check --mode dlp --stdin
  $ rigour hooks check --dlp-allow-last
    `)
    // A personal install's machine hooks carry --if-enabled: the guard runs here, not in a shell only POSIX has.
    .hook('preAction', async (_hooks, action) => {
        if (action.opts().ifEnabled) await runOnlyIfEnabled();
        if (!action.opts().git && !(action.name() === 'check' && !action.opts().stdin)) await leaveToCursorsOwn(action.name(), action.opts().tool);
    });

hooksCmd
    .command('init')
    .description('Generate hook configs for AI coding tools (Claude, Codex, Cursor, Cline, Windsurf)')
    .option('-t, --tool <name>', 'Target tool(s): claude, codex, cursor, cline, windsurf, all. Auto-detects if not specified.')
    .option('--dry-run', 'Show what files would be created without writing them')
    .option('-f, --force', 'Overwrite existing hook files')
    .option('--block', 'Configure hooks to block on failure (exit code 2)')
    .option('--brief', 'Also brief Claude Code, Codex and Cursor with the team\'s rules and lessons: at the prompt that starts each task, and on the first edit of each file (off unless asked)')
    .addHelpText('after', `
Examples:
  $ rigour hooks init                    # Auto-detect tools, generate hooks
  $ rigour hooks init --tool claude      # Generate Claude Code hooks only
  $ rigour hooks init --tool all         # Generate hooks for all tools
  $ rigour hooks init --dry-run          # Preview without writing files
  $ rigour hooks init --tool cursor -f   # Force overwrite Cursor hooks
    `)
    .action(async (options: any) => {
        await hooksInitCommand(process.cwd(), options);
    });

hooksCmd
    .command('brief')
    .description('Claude Code\'s prompt hook: brief the agent when a task starts, and take a person\'s answer to a question of Rigour\'s (installed by rigour setup); reads the hook payload on stdin')
    .option('--if-enabled', IF_ENABLED)
    .action(async () => {
        const stdin = await hookStdin();
        const reply = await hooksBriefCommand(stdin, process.cwd());
        if (reply) process.stdout.write(reply + '\n');
    });

hooksCmd
    .command('brief-file')
    .description('Edit hook: the team\'s word on a file the first time a session edits it, and its git history where that leaves room (installed by rigour setup); reads the hook payload on stdin. For one file at a terminal: rigour brief --files <file>')
    .argument('[file]', 'Not read: the hook takes its file from the payload on stdin')
    .option('--if-enabled', IF_ENABLED)
    .action(async (file: string | undefined) => {
        if (file !== undefined) {
            console.error(briefFileArgumentRefusal(file));
            process.exit(2);
        }
        const stdin = await hookStdin();
        const reply = await hooksBriefFileCommand(stdin, process.cwd());
        if (reply) process.stdout.write(reply + '\n');
    });

hooksCmd
    .command('stop')
    .description('Stop hook: review the branch against main (on main, what the session changed) before the agent finishes; reads the hook payload on stdin')
    .option('--tool <name>', 'Hook format to reply in: claude, codex or cursor', 'claude')
    .option('--if-enabled', IF_ENABLED)
    .action(async (options: any) => {
        const stdin = await hookStdin();
        const tool = options.tool === 'cursor' || options.tool === 'codex' ? options.tool : 'claude';
        const reply = await hooksStopCommand(tool, stdin, process.cwd());
        if (reply) process.stdout.write(reply + '\n');
    });

hooksCmd
    .command('run')
    .description('Everything Rigour does at one moment of an agent\'s work (a start, a prompt, before and after an edit or a command, a subagent, the finish), read from the hook payload on stdin: what rigour setup installs for Codex and Cursor')
    .requiredOption('--tool <name>', 'The agent whose hook this is: claude, codex or cursor')
    .option('--block', 'What the check after an edit finds must be fixed before the agent goes on')
    .option('--no-brief', 'Without briefings')
    .option('--no-dlp', 'Without the credential check')
    .option('--if-enabled', IF_ENABLED)
    .action(async (options: any) => {
        const reply = await hooksRunCommand(await hookStdin(), process.cwd(), options);
        if (reply) process.stdout.write(reply + '\n');
    });

program
    .command('answer [id] [answer]')
    .description('What waits for your yes or no here (a lesson, a habit, a rule\'s wording, a plan), and your answer: rigour answer <id> yes|no. A person\'s, in their own terminal: an agent\'s shell is refused')
    .option('--note <note>', 'Why, in your words')
    .action((id: string | undefined, answer: string | undefined, options: { note?: string }) => {
        process.exitCode = answerCommand(process.cwd(), id, answer, options);
    });

program
    .command('brief [goal]')
    .description('The briefing for the task in this checkout: the repository\'s rules, the team\'s verified lessons and settled points for the files it will likely touch, its build and test commands, and git history for those files (past fixes, files that change with them), at most 10, each cited. Goal: the argument, else the pull request\'s title and description, else the branch')
    .option('--files <list>', 'The files the task will touch, comma separated (default: the branch\'s changes and files the goal names)')
    .option('--json', 'Output the briefing in JSON format')
    .action(async (goal: string | undefined, options: any) => {
        process.exit(await briefCommand(process.cwd(), goal, { ...options, files: ownFileListOrExit(process.cwd(), options.files) }));
    });

program
    .command('outcomes')
    .description('What happened after recent pull requests merged: CI on the merge commit, later commits and fixes on their files, reverts. Needs the outcome loop on (learning.outcomes.mode, RIGOUR_OUTCOMES, or --outcomes)')
    .option('--pr <number>', 'Only this merged pull request')
    .option('--last <n>', 'The last n merged pull requests (default 20)')
    .option('--outcomes', 'Read outcomes for this run, whatever your settings say')
    .option('--no-outcomes', 'Do not read outcomes for this run (a team that requires them refuses this)')
    .option('--json', 'Output the records in JSON format')
    .action(async options => {
        process.exit(await outcomesCommand(process.cwd(), options));
    });

program
    .command('thread [key]')
    .description('The thread of an engineering task: what agents, checks, pushes and reviews did to it, in order. Key: a ticket (PROJ-123), a branch, or a pull request (#42); the checkout\'s own task by default')
    .option('--json', 'Output the thread in JSON format')
    .action((key: string | undefined, options: any) => {
        process.exit(threadCommand(process.cwd(), key, options));
    });

const backtestCmd = program
    .command('backtest')
    .description('Score the review against the points people made reviewing this repository (.rigour/backtest.json); exit 1 until every point is caught with no false block')
    .option('--last <n>', 'The front door: run on the last n merged pull requests (their human reviews and approved heads), no ledger needed')
    .option('--round <id>', 'Run one round only')
    .option('--reviewer', 'Run the reviewer too, with each round\'s human review hidden')
    .option('--share-deps', 'Run every round on this checkout\'s node_modules, not the commit\'s own lockfile (each round\'s report says so)')
    .option('--config-now', 'Review every round with today\'s rigour.yml, not the one at the commit')
    .option('--compare-prompts', 'Run the reviewer on every round twice, with the numbered steps and with the short prompt, and say which raised more of the points people made (two reviews a round)')
    .option('--deps-env', 'Install a commit\'s dependencies with your whole environment: sends your registry credentials to the registries the commit\'s .npmrc names')
    .option('--json', 'Output the score in JSON format')
    .option('-c, --config <path>', 'A rigour.yml to review every round with, as it is today (default: each commit\'s own rigour.yml)')
    .action(async (options: any) => {
        try {
            process.exit(await backtestCommand(process.cwd(), options));
        } catch (error: any) {
            console.error(chalk.red(error.message));
            process.exit(2);
        }
    });
backtestCmd
    .command('init')
    .description('Write ledger rounds from a pull request\'s human reviews (inline comments give file and line; body points need a pattern)')
    .requiredOption('--pr <number>', 'The pull request')
    .option('-c, --config <path>', 'Path to custom rigour.yml configuration')
    .action(async (options: any) => {
        try {
            process.exit(await backtestInitCommand(process.cwd(), options));
        } catch (error: any) {
            console.error(chalk.red(error.message));
            process.exit(2);
        }
    });

program
    .command('uninstall')
    .description('Take Rigour back out of this repository: switched off (personal), or its hook entries and MCP server out of the committed configs (team; your other settings stay), the files it created that you have not edited, and its git pre-push hook. Keeps rigour.yml and .rigour/ unless --all; --machine also removes it from this machine')
    .option('--all', 'Also remove rigour.yml, .rigour/ (dismissals, ledger), Rigour\'s .gitignore lines and its state in the git directory (.git/rigour*); with --machine, Rigour\'s whole home (~/.rigour)')
    .option('--machine', 'Also remove Rigour from this machine: every other repository setup switched on here, the user-level agent hooks and MCP server, the shared semantic search runtime, and what ~/.rigour holds for the install')
    .option('--dry-run', 'Say what would be removed, change nothing')
    .action((options: { all?: boolean; dryRun?: boolean; machine?: boolean }) => process.exit(uninstallCommand(process.cwd(), options)));

const profileCmd = program
    .command('profile')
    .description('One machine, many organizations: which home and team Rigour uses, chosen by repository');

profileCmd.command('list').description('List profiles').action(() => profileListCommand());
profileCmd.command('which').description('The profile and home that apply in this repository').action(() => profileWhichCommand(process.cwd()));
profileCmd
    .command('add <name>')
    .description('Add or replace a profile')
    .requiredOption('--match <entries>', 'Comma-separated path prefixes (~/work/acme) or origin remotes (github.com/acme/*)')
    .option('--home <dir>', "The home whose .rigour/ holds this profile's state")
    .option('--organization <id>', 'Team: organization id')
    .option('--team <id>', 'Team: team id')
    .option('--actor <id>', 'Team: actor id')
    .option('--repositories <patterns>', "Team: the team's repositories (github.com/acme/*)")
    .option('--database-url-command <command>', 'Team: a command that prints the database URL (never stored)')
    .option('--github-account <login>', 'The GitHub account whose token fetches pull request reviews')
    .option('--codex-home <dir>', "This profile's own Codex home: the codex judge runs with it as CODEX_HOME")
    .option('--cursor-shared', "Run the cursor judge under this profile although it reads your own Cursor rules and settings")
    .action((name: string, options: any) => profileAddCommand(name, options));

hooksCmd
    .command('push')
    .description('Push gate: before a push, run the review, the repository\'s own tools and the typed checks on the branch; a failure refuses the push. From an agent hook (PreToolUse payload on stdin, exit 2) or from git\'s pre-push (--git, exit 1)')
    .option('--stdin', 'Read the hook payload from stdin (the default)')
    .option('--git', 'Run as git\'s pre-push hook: the refs on stdin, the commit git is about to send')
    .option('--if-enabled', IF_ENABLED)
    .action(async (options: { git?: boolean }) => {
        const stdin = await hookStdin();
        const result = options.git ? await gitPushGateCommand(stdin, process.cwd()) : await hooksPushCommand(stdin, process.cwd());
        const out = pushHookOutput(result, !!options.git);
        if (out.stdout) process.stdout.write(out.stdout + '\n');
        if (out.stderr) process.stderr.write(out.stderr + '\n');
        process.exit(result.exitCode);
    });

hooksCmd
    .command('selftest')
    .description('Prove the git pre-push hook: in a scratch clone of a scratch remote, with the command this repository\'s installed hook runs (else the one setup would install), a push the gate must refuse is refused and the fixed push lands, read from the remote\'s refs')
    .action(async () => {
        const result = await selfTestGitPushHook(selfTestCommandFor(process.cwd()));
        for (const step of result.steps) console.log(`  ${step}`);
        console.log(result.ok ? chalk.green('  The push gate holds.') : chalk.red('  The push gate does not hold.'));
        process.exit(result.ok ? 0 : 1);
    });

hooksCmd
    .command('review-background', { hidden: true })
    .description('The detached model review the push gate starts once its checks pass: reviews the pushed commit in a worktree of its own and records the verdict')
    .requiredOption('--commit <sha>', 'The pushed commit')
    .requiredOption('--branch <name>', 'The branch it was pushed from')
    .requiredOption('--base <ref>', 'The main branch to review against')
    .option('-c, --config <path>', 'Path to custom rigour.yml configuration')
    .action(async (options: any) => {
        try {
            process.exit(await hooksReviewBackgroundCommand(process.cwd(), options));
        } catch (error: any) {
            console.error(error.message);
            process.exit(2);
        }
    });

hooksCmd
    .command('check')
    .description('Run fast hook checks for one or more files')
    .option('--files <paths>', 'Comma-separated file paths')
    .option('--stdin', 'Read hook payload from stdin (Cursor/Windsurf/Cline format)')
    .option('--block', 'Exit code 2 on failures (for blocking hooks)')
    .option('--timeout <ms>', 'Timeout in milliseconds (default: 5000)')
    .option('--mode <mode>', 'Check mode: "check" (default) or "dlp" (credential scanning)')
    .option('--agent <name>', 'Agent name for DLP audit trail (e.g., cursor, claude)')
    .option('--dlp-allow-last', 'Record the last DLP warning as learned false positives (hook feedback)')
    .option('--if-enabled', IF_ENABLED)
    .option('--brief', 'DLP mode before an edit: also give the team\'s word on the file, the first time the session edits it')
    .addHelpText('after', `
Examples:
  $ rigour hooks check --files src/app.ts
  $ rigour hooks check --files src/a.ts,src/b.ts --block
  $ echo '{"file_path":"src/app.ts"}' | rigour hooks check --stdin
  $ echo 'AWS_SECRET=AKIA...' | rigour hooks check --mode dlp --stdin
  $ rigour hooks check --dlp-allow-last

DLP learning:
  After a false-positive warning, run --dlp-allow-last to store a safe fingerprint
  in .git/rigour/dlp-feedback.json. Future scans allow matching generic patterns.
  Provider keys and high-confidence secrets are never learned away.
    `)
    .action(async (options: any) => {
        await hooksCheckCommand(process.cwd(), {
            ...options,
            dlpAllowLast: options.dlpAllowLast,
        });
    });

// Settings management (like Claude Code's settings.json)
const settingsCmd = program
    .command('settings')
    .description('Manage global settings (~/.rigour/settings.json) — API keys, providers, defaults');

settingsCmd
    .command('show', { isDefault: true })
    .description('Show current settings')
    .action(async () => { await settingsShowCommand(); });

settingsCmd
    .command('set-key')
    .description('Add or update an API key for a provider')
    .argument('<provider>', 'Provider name: anthropic, openai, groq, deepseek, mistral, together, gemini, ollama')
    .argument('<key>', 'API key')
    .action(async (provider: string, key: string) => { await settingsSetKeyCommand(provider, key); });

settingsCmd
    .command('remove-key')
    .description('Remove an API key for a provider')
    .argument('<provider>', 'Provider name')
    .action(async (provider: string) => { await settingsRemoveKeyCommand(provider); });

settingsCmd
    .command('set')
    .description('Set a configuration value (dot-notation)')
    .argument('<key>', 'Setting key (e.g., deep.defaultProvider, cli.verboseOutput)')
    .argument('<value>', 'Setting value')
    .action(async (key: string, value: string) => { await settingsSetCommand(key, value); });

settingsCmd
    .command('get')
    .description('Get a configuration value')
    .argument('<key>', 'Setting key')
    .action(async (key: string) => { await settingsGetCommand(key); });

settingsCmd
    .command('reset')
    .description('Reset all settings to defaults')
    .action(async () => { await settingsResetCommand(); });

settingsCmd
    .command('path')
    .description('Show settings file path')
    .action(async () => { await settingsPathCommand(); });

// Check for updates before parsing (non-blocking)
(async () => {
    // `rigour` alone: what it does and what to try first, then exit 0 (never the full help with exit 1).
    const bare = isBareInvocation(process.argv);
    if (bare) console.log(welcomeText(defaultBaseRef(process.cwd())));
    try {
        const updateInfo = await checkForUpdates(CLI_VERSION);
        // Suppress update message when stdout must be clean JSON:
        // --json, --ci flags, or hooks subcommand (Cursor/Claude parse stdout as JSON)
        const isSilent = process.argv.includes('--json') || process.argv.includes('--ci') || process.argv.includes('hooks');
        // Skip for local dev builds where package.json version hasn't been bumped
        const isDevBuild = CLI_VERSION === '1.0.0' || CLI_VERSION === '0.0.0';
        if (updateInfo?.hasUpdate && !isSilent && !isDevBuild) {
            // Use stderr so stdout stays clean for programmatic consumers
            console.error(chalk.yellow(`\n⚡ Update available: ${updateInfo.currentVersion} → ${updateInfo.latestVersion}`));
            console.error(chalk.dim(`   Upgrade: npm install -g @rigour-labs/cli@latest (or brew upgrade rigour), then rigour setup to point your hooks at it.\n`));
        }
    } catch {
        // Ignore version check errors
    }
    if (bare) return;
    // Usage telemetry (opt-in, anonymous): which commands run and how they end. Agent hooks run on
    // every edit and are left out; `review` reports itself before it exits.
    let commandStart = Date.now();
    program.hook('preAction', () => { commandStart = Date.now(); });
    program.hook('postAction', async (_root, action) => {
        const command = action.name();
        if (command === 'hooks' || action.parent?.name() === 'hooks' || command === 'telemetry') return;
        await trackUsage('command_run', { command, outcome: process.exitCode ? 'fail' : 'ok', duration: durationBucket(Date.now() - commandStart) }, { version: CLI_VERSION });
        await flushDailyUsage({ version: CLI_VERSION });
    });
    try {
        await program.parseAsync(configureHelp(program, process.argv));
    } catch (error) {
        // Whatever a command did not catch: one readable line and exit 1, never a stack trace (cli-error.ts).
        process.exit(reportUncaught(error));
    }
})();
