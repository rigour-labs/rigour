# Coding agents and MCP

Rigour reaches a coding agent in two ways. **Hooks** run Rigour's checks at fixed moments, whether or
not the agent asks: after an edit, before the agent says it is done, and before a push. The **MCP
server** gives the agent tools it can call itself: review the change, find an existing helper, recall
what the repository has learned. Hooks enforce; the MCP tools help the agent pass.

This page lists exactly what Rigour writes for each agent, the optional instruction file, every MCP
tool, and what to do when something does not fire. Setting Rigour up is covered in
[Get started](./QUICK_START.md) and [Team setup](./TEAM_SETUP.md); what each moment checks is in
[During development](./DEVELOPMENT.md).

## Which agents Rigour works with

| Agent | After every edit | Before "done" | Before push | Credential warnings (DLP) | MCP server written by setup |
| --- | --- | --- | --- | --- | --- |
| Claude Code | yes | yes | yes, in the agent and through git | yes, before every write, shell command or read | yes, in a new or an existing repository |
| Codex, once you [trust the hooks](#codex) | yes, its shell's writes too | yes | yes, through git | yes, before every write or shell command | yes |
| Cursor | yes | yes | yes, through git | yes, before a prompt is sent and before a write | yes |
| Cline | yes | no | yes, through git | yes, before every tool call | no |
| Windsurf (Devin Desktop): `.devin/hooks.json` or `.windsurf/hooks.json` | yes | no | yes, through git | yes, before code is written | no |
| Gemini CLI, or you in a terminal | no | no | yes, through git | no | no |

"Through git" is git's own `pre-push` hook, which Rigour installs in the clone. It applies to every
tool and to a push from your terminal. Claude Code also checks a push before the command reaches git.

Claude Code, Codex and Cursor are also briefed by their hooks, at the prompt that starts each task and before a file's
first edit: [when](./BRIEF.md#when-an-agent-is-briefed).

Every hook runs Rigour through Rigour's launcher, a small Node script, as `node -e "<loader>" hooks …`: one line
that bash, PowerShell and cmd all run as it is.

- A hook only your machine reads (a personal install's agent hooks, git's `pre-push` hook in `.git/hooks`) runs the
  machine's launcher, `~/.rigour/bin/rigour.mjs`, which `rigour setup` writes and which names the Rigour setup ran
  from: no download or registry, so it works offline, and an upgrade of that install reaches it without a new setup.
- A hook a team commits (project hook files, a tracked Husky script) runs the repository's launcher,
  `.rigour/bin/rigour.mjs`, which `rigour setup --team` and `rigour hooks init` write and you commit with the hooks
  (setup adds `!.rigour/bin/` to Rigour's `.gitignore` block). The loader finds it from the agent's project directory
  (Claude Code's `CLAUDE_PROJECT_DIR`, else where the hook runs) upwards; on a checkout without it (a branch from
  before Rigour) the hook does nothing. It pins the version that wrote it.

The launcher runs, in order: the install it names (the machine's), Rigour in the repository's `node_modules`, Rigour on
your `PATH`, and last `npx --yes @rigour-labs/cli@<version>` (the repository's runs only its pinned version, so a team
whose clones install that version as a dev dependency, or globally, never waits on npx). So a hook keeps working after
`npm uninstall -g @rigour-labs/cli`, a switch to another Node version with nvm or fnm (each has its own global
packages), or a cleaned store: it says in one line what it ran instead and that `rigour setup` repairs it, never a
Node stack trace. When nothing can run (no install, npx offline), it says so in one line and exits 1: git refuses the
push (the gate fails closed), and an agent carries on (a hook error that does not block). `rigour doctor` names a
hook whose launcher, or the install it names, is gone. A machine hook's `--if-enabled` is answered by the launcher
before anything else loads, so in a repository you have not switched on a hook costs one `git rev-parse`, never an
npx resolve. Node 22.13 or later is required, as `node` on the agent's `PATH`.

## Where the hooks go

| You run | Where the hooks are written | For which agents |
| --- | --- | --- |
| `rigour setup` (personal) | Each agent's user-level config, once per machine. Nothing in the working tree. | The agents installed on this machine: those with a `~/.claude`, `~/.codex` (or `$CODEX_HOME`), `~/.cursor`, `~/.codeium/windsurf` or `~/Documents/Cline` folder. Claude Code when none is found. |
| `rigour setup --team` | The repository, to commit. | The agents the repository shows signs of (below). Claude Code when there are none. |
| `rigour hooks init --tool <name>` | The repository. | The one you name: `claude`, `codex`, `cursor`, `cline`, `windsurf`, or `all`; several comma-separated. |

**Personal install.** The user-level files are `~/.claude/settings.json`, `~/.codex/hooks.json`, `~/.cursor/hooks.json`,
`~/.codeium/windsurf/hooks.json` and `~/Documents/Cline/Hooks/`. Each hook command carries
`--if-enabled`: the CLI finds the project (Claude Code's `CLAUDE_PROJECT_DIR`, else the hook payload's `cwd` or, from Cursor, its workspace folder, else
where the hook started), looks for a `rigour-enabled` marker in its git directory, and exits 0 without printing
anything when there is none. `rigour setup` writes that marker, so the hooks run only in repositories you have
switched on and stay silent everywhere else. Every hook is a plain command, so it runs in whatever shell the agent
uses: bash, or PowerShell (Claude Code on Windows without Git Bash). Before 6.13.0 the guard and the push gate were
`sh -c` wrappers that PowerShell cannot run; `rigour doctor` names them, and `rigour setup` replaces them in place.

**Team install.** `rigour setup --team` looks for these signs in the repository root:

| Sign | Agent set up |
| --- | --- |
| `CLAUDE.md` or `.claude/` | Claude Code |
| `.codex/` | Codex |
| `.cursor/` | Cursor |
| `.clinerules` | Cline |
| `.windsurfrules` or `.windsurf/` | Windsurf |

When none is present it falls back to the terminal it runs in (for example, `TERM_PROGRAM` naming
Cursor), and then to Claude Code. A `.gemini/` or `.vscode/` is recognised, but those
agents get no hooks. An `AGENTS.md` says nothing about which agent reads it: for Codex in a repository without a
`.codex/`, run `rigour hooks init --tool codex`. `rigour setup --team` writes the hooks for the agents it detects (the same signs,
plus `.cursorrules`). In a repository that commits Rigour's hooks already, a plain `rigour setup` leaves
them as committed and changes no file in the working tree.

**Adding an agent later.** `rigour hooks init --tool cursor` writes Cursor's hooks into the
repository. `--dry-run` lists the files without writing them. `--force` replaces a hook script Rigour
wrote earlier; a script of your own is never overwritten.

In every case a JSON config you already have is merged into: Rigour's earlier entries are swapped for
the new ones and everything else is kept. `rigour uninstall` takes them out and leaves a config you did not change since
as it was before setup, to the byte. A file that is not valid JSON is left alone and named.
`rigour hooks init` also installs git's `pre-push` hook (below).

## Hooks for each agent

`<cli>` stands for `npx --yes @rigour-labs/cli@<version>` in a team's files, and for
`node /…/@rigour-labs/cli/dist/bin.js` (the installed Rigour) in a personal install, where each command also
carries the guard described above. The guard answers before the rest of Rigour loads: in a repository you have not
switched on, a hook costs one `git rev-parse`.

### Claude Code

File: `.claude/settings.json` (team) or `~/.claude/settings.json` (personal).

| Event | Matcher | Command | What it does |
| --- | --- | --- | --- |
| `PostToolUse` | `Write\|Edit\|MultiEdit\|NotebookEdit\|Bash` | `<cli> hooks check --stdin`, plus `--block` when asked | Fast checks on every file just written, whichever tool wrote it. For a shell command, the files are found from the working tree, not the command: those git shows as changed or new and written since the call started (the `PreToolUse` Bash hook records when). A shell command that writes nothing costs one `git status` and says nothing. |
| `PostToolUseFailure` | `Bash` | the same | A command that failed may have written files too: Claude Code tells of it by this event. |
| `Stop` | none | `<cli> hooks stop --tool claude` (timeout 120 s) | Reviews the branch against main before the agent finishes. At most three stops, then the agent may finish and the finding still blocks the push. |
| `PreToolUse` | `Bash` | `<cli> hooks push --stdin` (timeout 1800 s); the CLI passes a command that is not a push straight through, after noting when the call started (for the edit check after it) | The push gate. A failure exits 2 and the agent is told each problem. `git push --dry-run` and every other command pass untouched. |
| `PreToolUse` | `Write\|Edit\|MultiEdit\|NotebookEdit\|Bash\|Read` | `<cli> hooks check --mode dlp --stdin` | Credentials in what the agent writes or runs: a real secret's format denies the call, anything else is a warning the agent sees. A read is recorded, for the context savings Studio measures. Other tool calls (a search, a web fetch, an MCP tool) start no process and are not scanned. |

With the briefing on (`rigour setup` turns it on):

| Event | Matcher | Command | What it does |
| --- | --- | --- | --- |
| `UserPromptSubmit` | none | `<cli> hooks brief` | The briefing, at the prompt that starts a task, and your answer to [a question of Rigour's](#questions-for-you). |
| `SessionStart` | `clear\|compact\|fork` | `<cli> hooks run --tool claude` | The task's briefing again once the context was shortened. |
| `SubagentStart` | none | the same | The rules that stop the work, in at most about 1,000 characters. After `/code-review`, the team's word on the change instead. |
| `PreToolUse`, `PostToolUse` | `AskUserQuestion`; that or `ExitPlanMode` | the same | What you are asked, and answer, in Claude Code's own prompts. |
| `PreToolUse` | as the credential check | the credential check's command, plus `--brief` | The team's word on a file before its first edit, in the same process. |

**Its own review.** `/code-review` (or `/review`) runs in a helper that does not see the main conversation. At that prompt, and for each
helper started until your next one, Rigour gives the rules, lessons, settled points and notes for the files under review: the
branch, uncommitted work included, a range (`main...feature`), or a path. For a pull request by number or a branch by name it says
nothing, and `ultra` runs in the cloud, where no hook of yours does.

### Codex

File: `.codex/hooks.json` (team) or `~/.codex/hooks.json` (personal; in `$CODEX_HOME` where you set it). Every event
runs one command, `<cli> hooks run --tool codex --block`:

| Event | Matcher | What it does |
| --- | --- | --- |
| `UserPromptSubmit`, `SessionStart`, `SubagentStart` | none | The briefing: at the prompt that starts a task, again after the context was shortened, in short for a subagent. |
| `PreToolUse` | `apply_patch`, `Bash` | A real secret's format is refused; the team's word on each file of a patch (the first four), and on a file a shell command writes by name. |
| `PostToolUse` | `apply_patch`, `Bash` | The fast checks on every file the patch or the shell command wrote. A finding goes back to Codex as feedback on the call. |
| `Stop` | none | The branch review before Codex finishes. At most three stops. |

**Trust them once.** Codex runs a hook only after you trust it, and skips an untrusted one without a word. After setup,
start `codex`, type `/hooks` and trust Rigour's. Until then only git's `pre-push` hook reaches Codex. `rigour doctor`
says whether they have ever run in this repository: Codex does not tell a tool what you trusted, so doctor goes by what
the hooks recorded when they ran. Codex ties the trust to the hook's text, so this file holds no version and one
command for everything: an upgrade does not ask for your trust again. A project's own `.codex/hooks.json` is read only
in a project you trust in Codex, and each person trusts its hooks once.

**Its own review.** `/review` and `codex review` send Codex's reviewer a prompt that names the commits. Rigour knows it by its wording
and gives the reviewer the rules, lessons, settled points and notes for the files they change. A review with instructions of your
own is a prompt like any other.

Codex has no push hook from Rigour; git's `pre-push` hook covers it.

### Cursor

File: `.cursor/hooks.json` (team) or `~/.cursor/hooks.json` (personal).

| Event | Command | What it does |
| --- | --- | --- |
| `stop` (`loop_limit: 3`) | `<cli> hooks stop --tool cursor` | The branch review before the agent finishes. |
| `beforeSubmitPrompt` | `<cli> hooks run --tool cursor` | Credential warnings on the prompt you are about to send, and the briefing at a prompt that starts a task. |
| `preToolUse`, on `Write\|Delete\|Shell` | the same | A real secret's format is refused, and so is an edit or a deletion outside an approved plan; the team's word on a file before its first edit. |
| `postToolUse`, on `Write\|Delete\|Shell`; `postToolUseFailure`, on `Shell` | the same, plus `--block` when asked | Fast checks on every file the edit or the command wrote, told to the agent. |
| `sessionStart` | the same | On a task's branch, the rules that stop the work, in short: some Cursor versions pass on only what this event adds. |
| `preCompact` | the same | Notes that the context is about to be shortened: the next prompt or edit carries the task's briefing again. |

With `rigour hooks init` and no `--brief`, `beforeSubmitPrompt` runs `<cli> hooks check --mode dlp --stdin`,
`afterFileEdit` runs `<cli> hooks check --stdin`, and only those two and `stop` are installed. Cursor's `subagentStart` takes no context, so a subagent there hears the word on each file it edits
and nothing at its start.

Cursor also runs the hooks written for Claude Code. In Cursor, where Rigour's hooks for Cursor are installed, those for
Claude Code do nothing, so nothing is checked or said twice; where they are not, they work.

Cursor has no push hook from Rigour; git's `pre-push` hook covers it.

### Cline

Files: `.clinerules/hooks/PostToolUse` and `.clinerules/hooks/PreToolUse` (team), or
`~/Documents/Cline/Hooks/PostToolUse` and `PreToolUse` (personal). Both are executable Node scripts.
Setup moves Rigour's own scripts to the installed version, as it does every agent's hooks; a script
of your own at either path is left alone.

| Hook | What it does |
| --- | --- |
| `PostToolUse` | For `write_to_file` and `replace_in_file` only: runs `<cli> hooks check --files <path>` with a 5-second limit and adds any finding to the agent's context. |
| `PreToolUse` | Sends the tool input's text values to `<cli> hooks check --mode dlp --stdin` with a 3-second limit and adds any warning to the agent's context. |

### Windsurf

File: `.devin/hooks.json` when it defines hooks, else `.windsurf/hooks.json` (team); `~/.codeium/windsurf/hooks.json` (personal). Devin Desktop (formerly Windsurf) reads `.windsurf/hooks.json` only when `.devin/hooks.json` is absent or defines no hooks, so setup merges into the one it reads, never creates `.devin/hooks.json` for Rigour alone, and moves only its own entries out of `.windsurf/hooks.json` once `.devin/hooks.json` is the one read.

| Event | Command | What it does |
| --- | --- | --- |
| `post_write_code` | `<cli> hooks check --stdin`, plus `--block` when asked | Fast checks after Cascade writes a file. |
| `pre_write_code` | `<cli> hooks check --mode dlp --stdin` | Credential warnings on the hook input before code is written. |

### Other agents, and the terminal

Rigour writes no hook or MCP config for Gemini CLI or VS Code. Their pushes, and yours, go
through git's `pre-push` hook.

### Questions for you

Some things only a person decides: whether a lesson or a habit holds, what a rule's clearer wording is. Each is asked
once, with its evidence. A session of Claude Code or Codex brings up at most one, as the agent finishes a turn, in a
line you see and the agent does not:

```text
Rigour asks: Always page with a cursor here?
  - src/list.ts: you changed offset to cursor
Answer here: yes 4821  or  no 4821. Or later, in Studio (rigour studio).
```

Type `yes 4821` (words after it are kept as your reason) and the agent is told what you decided. The number is there so
that an agent, which can start a turn by itself, cannot answer for you. Cursor has no line only you see, so there the
agent tells you that a question waits in Studio, and what about. In a terminal, `rigour answer` lists what waits and
`rigour answer <id> yes|no` answers; it refuses an agent's shell. Studio lists the same under *Needs you* on *This week*.

At most once a day, an agent that has nothing left to settle is asked for one of these itself: a clearer wording of a
rule nothing can check ([how](./RULES.md#a-rule-nothing-can-check-worded-so-that-something-can)).

### What `--block` changes

`--block` applies to the after-edit check. With it, a finding makes the check exit with code 2 (for
Cursor, it answers `continue: false`). Without it, the check reports the finding and exits 0.
`rigour setup` writes it, personal or team; `rigour hooks init` writes it only when you pass `--block`.
The stop and push hooks hold the agent regardless of this flag.

## Git's pre-push hook

Agent hooks only cover their agent. Git's `pre-push` hook covers every push from this clone.
`rigour setup` and `rigour hooks init` install it where git looks for hooks (`core.hooksPath`
included):

- No `pre-push` hook yet: Rigour writes one that runs `<cli> hooks push --git "$@"`, through the machine's launcher
  (above). When it falls back to npx and npx cannot fetch Rigour (offline), the hook says so in one line after
  npm's own error, and the push is refused. An earlier setup's npx line, or a line that ran an install by its path,
  is moved to the launcher.
- A `pre-push` hook another tool wrote: Rigour appends a comment and that one line, ending in
  `|| exit $?`. It never replaces that hook, and when the hook hands over with `exec` (a line after it
  would never run) Rigour leaves it as it is and prints the line to add yourself.
- A hooks directory outside the repository, such as a machine-wide `core.hooksPath`: Rigour leaves it
  alone and prints the line to add yourself.
- A hooks directory in the repository that a tool manages, such as Husky's: Rigour never writes into
  a generated folder (Husky 9 points git at `.husky/_`, stubs it rewrites on every install that run the
  tracked `.husky/pre-push`). A team install appends the line to the tracked script, which setup lists
  among the committed files it writes, and creates `.husky/pre-push` only when Husky is set up and the
  file is missing. A personal install leaves it alone and prints the line, since a personal install
  changes nothing in the working tree. `rigour uninstall` takes the line back out.
- After an upgrade, setup moves the version Rigour's line pins, wherever it is (`.git/hooks/pre-push`, a
  hooks directory in the repository, a tracked Husky script), and says `UPDATE <file>`; every other line
  of the script stays byte for byte. A personal install prints the updated line for a tracked script and
  says the one there is stale. `rigour doctor` counts the line in its version check.

The hook gates the commit git is about to send, and the gate checks the checked-out tree. So it
refuses a push of a commit other than the checked-out one (`git push origin other-branch` from
`main`), naming each such ref: it would otherwise pass code it never checked. Check out that branch
and push from there. Pushing several refs that all point at the checked-out commit runs the gate once.
It also refuses a push while tracked files have uncommitted changes, for the same reason. Deleting a
remote branch passes. A failure exits 1 and git does not push.

What the gate refuses, through git or in the agent: the review's findings that must be fixed, the branch checks, and
the project's own tools ([CHECKS.md](CHECKS.md#the-push-time-toolchain)). A check that could not run (a gate that
crashed, a program that is not there, dependencies not installed) is listed as one that could not run and does not
block the push; the credential check is the exception and fails closed, since a push cannot be taken back. In
report-only every failure is said and the push goes ahead, except a real credential the push would add (a provider's
key format or a private key, as the security gate finds them), which is still refused. The refusal says which it is:
the credential was blocked, and the other checks are listed apart as ones that would have blocked the push and did not.

The credential check reads every commit the push sends, each for the lines it adds, not only the branch's net change:
a key one commit adds and a later commit removes is still in the history the push carries to the remote. Through git,
the pushed commits are those git names (less what the remote's refs hold); in the agent, the checked-out commit's
history less what any remote-tracking branch holds. The refusal names the commit, the file and the line, and says how
to take the key out of history (`git rebase -i <commit>~1`, mark the commit `edit` and remove it, or squash the
branch) and to rotate it. It reads the files the review reads for credentials, with the same exceptions (tests,
fixtures, examples, documented example keys), and the newest 1000 commits of a push; older ones are listed as not
read, not blocking. `gates.security.hardcoded_secrets: false` turns it off with the review's own credential check.

The gate prints its verdict and its findings, nothing else. What the checks log as they run goes to
`.git/rigour/push-gates.log`, written again on each push, and a failed push names it. `RIGOUR_VERBOSE=1` prints that
logging on the terminal as it happens.

The hook lives in `.git/hooks`, which a clone does not carry, so each person runs `rigour setup` once
per clone. `rigour hooks selftest` proves the hook with a real push: in a scratch clone of a scratch
remote, with the command this clone's installed hook runs (or, with none installed, the one setup would
install), a push with an export nothing uses must be refused and the fixed push must land, read from the
remote's refs.

## Credential warnings (DLP)

The DLP hooks look for credentials in what is about to reach the agent or a tool, so you can replace
them with a reference before they leave your machine. They are written with every agent's hooks.

| Agent | Hook | What is scanned |
| --- | --- | --- |
| Claude Code | `PreToolUse`, on Write, Edit, MultiEdit, NotebookEdit, Bash and Read | The tool call's input |
| Codex | `PreToolUse`, on `apply_patch` and `Bash` | The lines a patch adds, or the command |
| Cursor | `beforeSubmitPrompt`; `preToolUse` on `Write` | Your prompt; what the write puts in the file |
| Cline | `PreToolUse` | The text values of the tool input |
| Windsurf | `pre_write_code` | The hook input before code is written |

A secret-named key given a literal that is no placeholder, reference or test value (`password = "…"`,
`DB_PASSWORD=…`) is a warning Claude sees, never a denial; `gates.security.secret_assignments: false` turns
it off. For Claude Code the scan reads the tool call's own text (a Write's content, an Edit's new string),
not its JSON envelope, where every quote is escaped.

It looks for cloud keys (AWS, GCP service accounts, Azure), provider API keys (OpenAI, Anthropic,
GitHub, Stripe, Twilio, Slack, SendGrid), private keys, database URLs with credentials, bearer tokens
and JWTs, password and `.env`-style assignments, credentials in URLs, CI and registry secrets, and
high-entropy encoded values.

For Claude Code, Codex and Cursor's writes, a credential in a real secret's format (a provider's own key format such as an AWS
access key or a Stripe live key, a private key, a GCP service account) **denies the tool call**: the
agent is shown the reason, and the credential is never written. Anything the scan only suspects
(a database URL with a password, a high-entropy value) is a warning added to the agent's context
beside the tool result. Before 6.13.0, a Claude Code payload was mistaken for Cursor's and nothing
was scanned; the hooks pin Rigour's version, so run `rigour setup` (or `rigour hooks init`) after
upgrading to move them to the new one.

For a prompt in Cursor, and for the other agents, the DLP hooks **warn and never block**: the hook command carries no `--block`.
The hook prints the warning (for Cursor, as a message on the prompt; for Cline, in the agent's
context) and records it in the event log, `.git/rigour/events.jsonl`.

A warning that is wrong can be taught once:

```bash
rigour hooks check --dlp-allow-last
```

This stores a fingerprint of the value's shape (not the value) in `.git/rigour/dlp-feedback.json`, on this machine only.
Provider keys, private keys, tokens and high-entropy secrets are never learned away.

## Instructions

Instruction files are optional. The MCP tools describe themselves and the hooks enforce, so an agent
does not need to be told about Rigour for it to work.

`rigour setup --team --instructions` writes two files, each only where the repository has none:

- `AGENTS.md`, the file most coding agents read, containing the section below under an
  `# Agent instructions` heading.
- `CLAUDE.md`, one line: `@AGENTS.md`, so Claude Code reads the same file.

Where you already have them, Rigour keeps yours and prints what to add (`--force` replaces them). In a
repository that commits Rigour's hooks already, `rigour setup --instructions` writes them the same way.
If you keep your own `AGENTS.md`, paste this section into it:

```markdown
## Rigour

This repository uses Rigour. Its hooks check your work after each edit, before you finish and before a push.

- Before you say a task is done, `rigour review --base origin/main` (or the `rigour_review` MCP tool) must show nothing to fix. Fix what it reports in your change.
- Before writing a new helper, ask `rigour_check_pattern` whether one already exists.
- Never edit `rigour.yml`, add an ignore, or dismiss a finding to make a check pass. Whether a finding is wrong is a person's call.
- Never push with `--no-verify`.
```

## The MCP server

### How it is registered

| Install | Claude Code | Cursor |
| --- | --- | --- |
| Personal (`rigour setup`) | `claude mcp add --scope user rigour -- <server>`. Needs the `claude` CLI on `PATH`; if it is missing, setup prints the command to run. A server already registered as `rigour` is left as it is; if it is not Rigour's, setup and `rigour doctor` say so, naming every agent whose server holds the name, and ask you to rename it, since Rigour's tools are not registered over it. | Merged into `~/.cursor/mcp.json` under `mcpServers.rigour`, only when Cursor is installed. An existing `rigour` entry is left as it is. |
| Team (`rigour setup --team`) | `.mcp.json` at the repository root, under `mcpServers.rigour`. Rigour's own entry is moved to this version: only its `command` and `args` change, and its `env` and any other keys stay. An entry that runs something else is kept as it is. An `.mcp.json` that is not valid JSON is left alone. | `.cursor/mcp.json`, under `mcpServers.rigour`, the same way. A file that is not valid JSON is left alone. |

For Codex, see [below](#rigours-tools-in-codex). Setup writes no MCP config for Cline or Windsurf. The server speaks MCP over stdio, so any
client that starts stdio servers can be given the same command.

### Rigour's tools in Codex

Codex reads MCP servers from `~/.codex/config.toml` (or a project's `.codex/config.toml`). `rigour setup` adds this
table at the end of the first when Codex is installed, `rigour setup --team` of the second when the repository has a
`.codex/`:

```toml
[mcp_servers.rigour]
command = "npx"
args = ["-y", "@rigour-labs/mcp@<version>"]
```

Everything else in the file stays as it is, comments and order included; a later setup moves only the version, and
`rigour uninstall` takes the table out again. An entry you wrote yourself is kept, and a file that defines its servers
as one value (`mcp_servers = { … }`) is left alone and named. If the first start is too slow for Codex (it downloads the
package), add `startup_timeout_sec = 30` to the table. Each call serves the repository named
by its `cwd` argument, else the directory the server started in (see [Which repository it serves](#which-repository-it-serves));
add `env = { RIGOUR_CWD = "/path/to/repo" }` to the table to pin one. Codex then lists the tools below.

### What it runs

`<server>` is:

```bash
npx -y @rigour-labs/mcp@<version>
```

`<version>` is the exact version of the CLI that wrote it, the same version every hook pins the CLI to, so
the agent's tools and its hooks always come from one release. `rigour setup` writes it, and re-running
setup after an upgrade moves both. An entry you changed yourself (another command or path) is left as
it is. When the CLI runs from a source checkout, the config points at that
checkout's `packages/rigour-mcp/dist/index.js` with `node` instead. `rigour uninstall --machine`
removes the user-level registrations.

### Which repository it serves

Each tool call works in the repository given by the call's own `cwd` argument, else `RIGOUR_CWD`,
else the directory the server started in. Set `RIGOUR_CWD` in the server's `env` when your client
starts servers somewhere other than the repository.

### The tools it lists

Each listed tool costs every agent session its definition in context, so by default the server lists
only the core tools. Set `RIGOUR_MCP_TOOLS` in the server's `env` to list more: a comma-separated list
of groups (`governance`, `context`, `telemetry`), or `full` for all of them. Unknown names are
ignored. A repository whose `rigour.yml` sets `gates.agent_team.enabled` or `gates.checkpoint.enabled`
to `true` gets the governance group without asking. A tool that is not listed can still be called by
name.

```json
{
  "mcpServers": {
    "rigour": {
      "command": "npx",
      "args": ["-y", "@rigour-labs/mcp@<version>"],
      "env": { "RIGOUR_MCP_TOOLS": "governance" }
    }
  }
}
```

**Listed by default**

| Purpose | Tool | What it is for |
| --- | --- | --- |
| Review | `rigour_review` | Review the change before calling it done: uncommitted work, or the whole branch with `base`. Only findings on changed lines, each with file, line and a fix. With `mode: "agent"` it also returns the risky changed functions and what to check in each, for the agent to review with its own model. |
| Review | `rigour_review_ack` | Record the agent's verdict on one of those functions (`fixed` or `no_issue`, with a note). It holds until the function's code changes. |
| Review | `rigour_reviewer_verdict` | Read what the model [reviewer](./REVIEWER.md) last decided for the branch: items to fix, and whether the verdict is for the current commit. Read-only. |
| Review | `rigour_check` | By default the agent's change, judged as the stop hook and push gate judge it (fail means something to fix in the change). With `files`: those files. `scope: "repo"`: the whole repository, for an audit. |
| Review | `rigour_get_fix_packet` | After a failed `rigour_check`: the change's must-fix items, then its notes, a page at a time (5 by default, at most 10), each with `file:line` and the fix. See [Fix packet](./FIX_PACKET.md). |
| Reuse and context | `rigour_index` | Build or update the pattern index (`.git/rigour/patterns.json`): the functions, classes, methods and types of every code file git knows, embedded locally so they can be found by intent. |
| Reuse and context | `rigour_context_scope` | Before reading source files: a small edit scope (3 to 10 files) with signatures, for a plain-language description of the task. |
| Reuse and context | `rigour_check_pattern` | Before writing a new function, component, hook or class: whether one already exists (by name, intent or signature, or by its `code` under any name), and known vulnerabilities. With no match it lists code that may do it already, for the agent to look at. Refuses writes to protected paths such as `.github/` and `rigour.yml`. |
| Before writing | `rigour_brief` | Once at the start of a task: the team's rules, verified lessons and settled points for the files it will touch, code that exists already, notes agents saved, the repository's build and test commands, and its git history for those files (past fixes, files that change with them), at most 10, each cited. See [The briefing](./BRIEF.md). |
| Memory and lessons | `rigour_recall` | At the start of a task: the stored conventions and lessons that match it by meaning, plus promoted team knowledge when a team is configured. |
| Memory and lessons | `rigour_remember` | Store a convention for later sessions, for this repository, for all your repositories, or as a team candidate a person can promote. Values containing credentials are refused. |

**Governance group** (`RIGOUR_MCP_TOOLS=governance`, or turned on by `rigour.yml`)

| Tool | What it is for |
| --- | --- |
| `rigour_agent_register` | Say which files (globs) an agent works on when several share a checkout. Another agent that writes there is told who claimed them and when it was last active; its edit is never refused. A claim lapses after 8 hours without a write or checkpoint. Where an operator set a lock (`.rigour/operator-scopes.json`, or [an exact grant](./FIREWALL.md)), a write outside the agent's own scope is reported as before. |
| `rigour_agent_deregister` | Release that scope when the agent is done. |
| `rigour_checkpoint` | Record progress, changed files, a summary and a self-assessed quality score during long work; refreshes the pattern index for the changed files. |
| `rigour_handoff` | Hand a task to another agent, with the files in scope and context. |
| `rigour_handoff_accept` | Accept a handoff by ID or discover a pending handoff by exact task ID; only the named recipient can. For a fresh chat, use the task ID and configured recipient identity; choose explicitly if multiple matches. |
| `rigour_hooks_check` | Run the after-edit checks on given files, or the DLP scan on given text. |
| `rigour_hooks_init` | Write an agent's hook config, as `rigour hooks init` does; `dlp: false` leaves out the DLP hooks. |
| `rigour_run` | Run a command after a command firewall check and a person's approval in Studio. With no answer within 60 seconds it is denied. |
| `rigour_run_supervised` | Run an allowlisted command and check quality gates. Open `rigour studio` from the same checkout and approve within 60 seconds. A command failure ends the run. Gate failures retry up to the iteration limit (default 3). |

**Other groups**

| Group | Tool | What it is for |
| --- | --- | --- |
| `context` | `rigour_explain` | Why the checks failed, in plain language. |
| `context` | `rigour_forget` | Remove a stored memory by key. |
| `context` | `rigour_context_explain` | Why files were included in or left out of a context scope, and the cache state. |
| `context` | `rigour_security_audit` | Check the project's dependencies for known vulnerabilities. |
| `telemetry` | `rigour_context_stats` | How much context the scoped reads returned against what was available. |
| `telemetry` | `rigour_task_cost` | Rigour's estimate of the context and cost its scoped reads avoided for a task. |
| `telemetry` | `rigour_cache_stats` | Hit and miss counts across Rigour's cache layers. |

The server also answers a few tools that no group lists, for scripts and dashboards:
`rigour_status`, `rigour_list_gates`, `rigour_get_config`, `rigour_mcp_get_settings`,
`rigour_mcp_set_settings`, `rigour_check_deep` and `rigour_deep_stats`.

## Several organizations on one machine

A profile keeps each organization's memory, lessons, settings and team apart, chosen by repository; the
MCP server refuses a call for a repository of another profile. See [Profiles](./PROFILES.md).

## Troubleshooting

### Start with `rigour doctor`

```bash
rigour doctor
```

For this repository it reports, each as working (fired in the last seven days), set up (configured but
not seen firing), broken, or missing, with the command that fixes it:

- the project settings (`rigour.yml`, or a personal install's defaults);
- the after-edit hook for Claude Code, Codex, Cursor and Windsurf, in the project and, for a personal
  install, at user level. It names the old hook that passes a variable the agent never sets, so no
  edit is checked (fix: `rigour setup`, which rewrites Rigour's own entries in the project or, for a
  personal install, at user level). Cline's hooks are checked too. For Windsurf it names the file Devin Desktop reads, `✘` when Rigour's hooks are only in the one it ignores (fix: `rigour setup`);
- the stop hook;
- whether Codex runs Rigour's hooks: when each last ran here, or that none ever has, which is what a hook you have not
  trusted looks like (fix: `/hooks` in Codex);
- the MCP server, found in `.mcp.json`, `~/.claude.json`, `~/.cursor/mcp.json` or Codex's `config.toml`, or seen through tool
  calls;
- whether the agent hooks (Claude Code's, Cursor's, Windsurf's and Cline's) and the MCP server run the Rigour that is installed. Each pins a version, so an upgrade
  reaches them only when `rigour setup` rewrites the pin; doctor names the pinned and the installed version (fix:
  `rigour setup`). An MCP entry on a floating major (`@rigour-labs/mcp@6`, written before 6.13.0) is called out too;
- the pull request workflow;
- settings an older Rigour wrote that no longer do what they say:
  - a `rigour.yml` made from a preset that blocks on every security finding (healthcare, fintech,
    government, devsecops) before `gates.security.block` existed: its security findings are shown as
    notes. `rigour setup` adds `block: true`, keeping the file's comments;
- block opt-ins the team committed to `rigour.yml`, as information (`○`), never as a failure: for
  `gates.deprecated_apis.block_security_deprecated: true` (older `rigour init` wrote it for everyone) the line
  reads `deprecated_apis: blocks proven deprecated security APIs`. Keep it if your team chose it; otherwise
  delete the line and those findings become notes. Rigour never changes it.

The old edit hook also says so itself: on every edit it prints that it checks nothing and to run
`rigour setup`, and exits 1, which the agent shows you without stopping the edit.

When the clone has Rigour's `pre-push` hook, doctor also runs the same real-push test as
`rigour hooks selftest`. Where Husky or another tool runs the hooks from the working tree, doctor says
so and whether Rigour's line is in the script it runs (`✘` with the line to add when it is not).

### A hook does not fire

- **Personal install, wrong repository.** The hooks stay silent in a repository you have not switched
  on. Run `rigour setup` in it. The marker is `rigour-enabled` in the directory
  `git rev-parse --git-common-dir` prints.
- **Codex, not trusted.** Codex skips a hook until you trust it, and says nothing. In `codex`, type `/hooks` and trust
  Rigour's; do it again if a setup changed `hooks.json` (with other options, or from a version before one that changed it).
- **The agent has not reloaded.** Reload the Cursor window (its Output panel has a Hooks log) or the
  Windsurf editor after the hooks are written.
- **The agent was not set up.** Setup writes hooks only for the agents it found. Add one with
  `rigour hooks init --tool <name>`.
- **A config was skipped.** Setup prints `SKIP` (or "Left alone") for a config that is not valid JSON.
  Fix the JSON and run setup again.
- **The push went through.** The agent's push hook acts only on commands that contain `git` and
  `push`. Check that the clone has the git hook (`rigour doctor`); if your hooks directory is outside
  the repository, or a personal install found it committed in the repository, add the line setup
  printed to your own `pre-push` hook.
- **The first run is slow.** A hook that runs the pinned CLI through `npx` (a team's committed hooks) downloads
  it on first use, and fails offline until it has. Cline's after-edit script gives the check 5 seconds.

### The MCP server is not listed

- **Claude Code, personal install.** `claude mcp get rigour` shows whether it is registered. If setup
  printed a `claude mcp add` command because the `claude` CLI was not found, run that command.
- **Claude Code, team install.** The server is in `.mcp.json` at the repository root, under
  `mcpServers.rigour`. Setup leaves an `.mcp.json` that is not valid JSON untouched and says so.
- **Cursor.** Look for `mcpServers.rigour` in `.cursor/mcp.json` or `~/.cursor/mcp.json`.
- **The server is listed but a tool is not.** Only the core tools are listed by default; set
  `RIGOUR_MCP_TOOLS` as shown above.
- **Calls are refused for this repository.** The server applies the profile of the repository it
  serves and refuses calls for another profile's repositories. Set `RIGOUR_CWD`, or see
  [Profiles](./PROFILES.md).
- **The server does not start.** It needs Node 22.13 or later.
