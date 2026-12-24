# The briefing

Before an agent writes, Rigour briefs it the way a senior on the team would: the repository's own rules, the team's
verified lessons and the points the team settled against, for the files the task will likely touch. At most ten items,
each cited to where it came from. The same rules and lessons the reviewer checks a change against, given before the
code exists instead of after it.

On a repository Rigour has no record of yet, the briefing is built from what the repository already holds: how it
builds and tests, its contributor and agent rules summarized, and what git history says about the task's files (see
[A repository with no record yet](#a-repository-with-no-record-yet)).

It also says what Rigour already keeps and an agent would otherwise have to ask for: [code that exists
already](#code-that-exists-already) and [the notes earlier agents saved](#notes-agents-saved).

```text
Rigour briefing for PROJ-123: how this team builds the code this task will likely touch. Follow these. When you finish, Rigour checks each [must] it can, by its words or by asking you, and one your change breaks holds you until it is fixed or a person accepts it.
1. [must] Every job in `src/jobs/` must take `withLock()` before its first read; a job that reads first double-sends. (AGENTS.md)
2. src/jobs/retry.ts: Bound the retry window at both ends: `updated_at` between since and until. (learned in PR #12)
3. [settled] settled against, do not do or raise it: Wrap `retryJob` in a second try/catch. (learned in PR #14)
4. Already in this codebase; look here before writing your own: `withBackoff(run, tries)` in src/lib/backoff.ts:8. (the code index, checked just now)
```

## When an agent is briefed

- **The first edit of a file** (the main one). The first time a session edits a file, the agent is told what the team
  asks of that file: the requirement rules that name it or its folder, the lessons learned on it, then those a person
  widened to its folder or to the whole repository (`rigour learn-reviews --scope <id> --to folder|repo`, see
  [the reviewer](./REVIEWER.md)), the points settled against on it, a note the team approved or an agent saved about it; then, where those leave
  room, the file's recent
  fixes and the files that usually change with it (from git history), and the guidance rules that name it. At most
  three, each cited; nothing when nothing applies. Once per file per session. Beside those three: up to three of the
  [habits a person confirmed](./HABITS.md) for files like it, each once a session. And on this edit or a
  later one: the code that exists already, when the edit writes it again. This is when the task's files are known,
  and so when a briefing can be specific.
- **An edit that takes out or brings in a name another repository uses**: where it is used there, each name once a
  session ([A change that reaches another repository](./OTHER_REPOSITORIES.md)).
- **The prompt that starts a task.** Up to ten items for the task as a whole: at a session's first prompt, and again at
  a later one that starts another task. At that moment often only the goal's words are known, so this briefing is the
  thinner of the two.

**Another task in the same session.** A prompt starts one when it asks for something to be made or changed and names at
least two things the work so far never named, when it names another ticket, or when it says so ("next task: …", "the same
for the invoices"); so does a switch to a branch whose name says none of the work in hand. "Yes", "continue", "fix the
tests", a question, a pasted error, or a prompt that begins with "also" goes on with the task and is not briefed. The
rule reads words alone and leans to no. On 45 example prompts it was settled on it is right on all, on 40 written
beside them and kept apart on 39 (it briefs once where nobody needed it); both lists are ours, not a sample of real
sessions. The second briefing leaves out what the session was told already, and when nothing is new nothing is said.

**After the context was shortened** (compaction) the agent gets the task's briefing again, and each file's word again at
its next edit. After `/clear` the next prompt starts over. A resumed session keeps what it was told.

**A subagent** starts with the rules that stop the work, for the task its session was briefed for, in at most about
1,000 characters, and gets each file's word before its own first edit of it. Claude Code and Codex only: Cursor's hook for a
subagent takes no context.

In Codex, whose one edit can touch many files, the first four files of a patch are briefed. For a shell command, only a
file it names as its target (`> a.ts`, `tee a.ts`) is.

## Order and limits

1. Must rules for the task's files: worded as an order (must, never, do not), or set to stop by a person. What happens
   when one is broken: [Rules your team wrote](./RULES.md).
2. The team's lessons for those files: verified ones, or candidates too when the team's reviewer is shown them
   (`gates.deep.review_lessons: all`), so the agent is told what the reviewer will check. A candidate is a review
   point as its reviewer wrote it, which no person has confirmed: often a remark about that one pull request ("Is this
   name final?", a reply to the author), not an instruction for the next task. That is why the default serves verified lessons
   only. A new team sees few lessons in its briefings until a person confirms some (Studio, or
   `rigour learn-reviews --promote`): by design, a person decides what the team's agents are told. Every worktree of
   the repository briefs with the same ones (see [REVIEWER.md](./REVIEWER.md#how-it-learns)).
3. Points the team settled against, so the agent neither does them nor raises them. Then the notes a person approved for
   the team about the task: up to three, marked `[approved]`. Then the [habits](./HABITS.md) a person confirmed for
   those files: up to five.
4. Code that exists already for the task (one item, up to three functions, hooks, classes or methods).
5. Notes agents saved about the task: up to two, marked `[note]`.
6. How the repository builds and tests (one item).
7. Code that may exist already under other words (one item, candidates by file).
8. Past fixes on the task's files, and the files that usually change with them (from git history).
9. Guidance rules that name the task's files.
10. The titles of the other saved notes (one item).
11. The repository's own rules for any task, summarized: up to four.

When there is more to say than fits, the end of this list is what goes: a note or a past fix never takes the place of
a rule or a lesson.

At most `brief.max_items` (default and ceiling 10). A rules file is read one rule per top-level bullet, numbered
item or paragraph, never cut mid-sentence. A block under 40 characters is a rule only when it has three words or more
and is worded as a requirement (must, never, always, only, every, do not) or names code (`` `pnpm` ``, `timeout=`,
`get_json()`): "Always pass timeout= to get_json." is a rule, "Keep them short." is not. A paragraph that introduces a list ("…must call one of these:") joins its
items as one rule when they are too short to be rules alone (`withLock()`); before items that are rules, it is a rule
of its own only if it asks something (must, never, should…), and otherwise it is not a rule ("The rules below:"). A
rule over 400 characters is served as its first sentence and where the whole rule is (`full rule: AGENTS.md:12`),
and a briefing stops adding items once they reach 3,000 characters together. A rule from a folder's own rules file (`services/billing/AGENTS.md`)
is briefed only for a task in that folder. When nothing applies, the briefing is empty, never padded.

A lesson is cited by the pull requests it was learned in. With a [team database](./TEAM_DATABASE.md), one a teammate
approved or rejected also says who, by the display name the team database holds, never a login or an email:
`(learned in PR #12, approved by Jane D. (team))`; "a teammate" when the administrator set no name.

## Code that exists already

The pattern index (`rigour setup` builds it, `rigour index` rebuilds it, every edit updates it) lists what the
repository declares: functions, hooks, components, classes and the methods of each class, in TypeScript, JavaScript
(`.mjs` and `.cjs` too), the `<script>` of Vue and Svelte files, Python, Go, Rust, Java, Kotlin, C#, Ruby and PHP. It
holds every code file git tracks or would add, wherever it is, except tests, dependencies (`node_modules`, `vendor`),
`dist`, and files over 1 MB; a generated or minified file is listed with nothing in it. A briefing reads it in three
places:

- **For what the task names.** The identifier itself (`formatMoney`), or all the words of its name side by side in any
  form ("format the money", "money formatting"). Words scattered over the goal name nothing.
- **For a task in other words.** "Show the price in dollars" does not name `formatMoney`, so a short list of candidates
  is given, by file (at most 8 files, 32 names), for the agent to judge. They are picked by the words of their names,
  files and comments, common synonyms (price, amount, money; fetch, get, load) and closeness to the files the task
  names. With [semantic search](./QUICK_START.md) installed and the index embedded, what is alike in meaning comes first.
  When nothing stands out there is no list.
- **For an edit.** What the edit declares that its file does not have yet. The same code is enough under any name, also
  with its variables renamed. Otherwise the same name exported elsewhere, when the name is specific (`formatMoney`, not
  `run`) and is not a class's method; a similar name only when the two bodies are nearly the same. Claude Code is told
  beside the edit it is making, so it can change it, not before it thought of it.

```text
4. This codebase may have it already. Candidates, by their names only and not checked; open the ones that sound right before writing your own:
   src/utils/money.ts: formatMoney, roundToCents
   src/billing/invoice.ts: Invoice.totalText
   (the code index)
```

```text
Rigour, on this edit of src/receipt.ts: `toDisplayPrice` exists already (the same code with other variable names): `formatMoney(cents: number): string` in src/utils/money.ts:2. Use that one instead of a second copy; if you are moving it, take it out there. (the code index, checked just now)
```

It is a pointer, never a block. Only code other files can call is named: not a test's or an example's, a type or a
constant, nor a name three or more files export (`run`, `GET`), which is a convention rather than a helper. A method is
named only when its name is specific: a `render`, `handle` or `toString` in every class says nothing. A copy is named
even when the original is not exported, and the line says so.

**The same code.** Two bodies are compared without their comments, layout, quotes, semicolons and the function's own
name, and once more with their parameters and local variables numbered. A body under 25 tokens is not compared: a
getter or a one-line delegation is alike by nature.

What the two take and return, their defaults and types, and what the names they use stand for in their own files (an
import, a constant, a helper, a field a constructor sets) are compared next. Only when those are the same too is an agent
told to use the one there is. When they are not, it is told that the code is nearly the same, and what differs:

```text
Rigour, on this edit of src/pay/currency.ts: `toSmallest` looks like it exists already (nearly the same code; `zeroDecimal` is not the same there): …
```

A name neither file declares, such as an inherited field, is not compared.

**What an edit costs.** The index is kept in the checkout's git directory (`.git/rigour/`). An edit adds what it
changed to a small file beside `patterns.json`, whatever the size of the repository, and what the agent is about to write
is compared with a short list made for that. `patterns.json` itself is written again, whole, once about 1 MB was added.
The vectors of semantic search are in a file of their own, read only by a search. New code gets its vector in the
background, from a process the next session's first briefing starts; until then it is found by its words alone.

**A missing or old index.** Without an index (a fresh clone or worktree where `rigour setup` has not run since) the
briefing says nothing about code, and an agent's first checked edit builds one. An index an earlier version of Rigour
wrote is read again whole, once, by the first briefing or edit. Before a session's first briefing (`rigour brief` and
`rigour_brief` too), files changed since they were indexed, such as by a pull, are read again, up to 200 of them; past
that the briefing uses the index as it is, and one process of its own brings it up to date meanwhile. What is said to exist is looked up in its file first, so a helper
that was deleted or renamed is never named, and one that moved is cited where it is now.

**What it misses.** Without the on-device model it knows words, not meaning. On the 15 intents of
`scripts/eval/pattern-intent.json`, all worded differently from the code, the list holds the right function for 11, and
on the 15 tasks of `reworded-tasks.json` for 8, and on 15 harder ones in the same file for 1. With the model it holds 15,
13 and 11 (`node scripts/eval/reworded-tasks.mjs`). On large public repositories, by words, expect less: asked 15 new tasks in other words, it listed the right function for 4. A copy that was changed in more
than its names, a function without a name of its own (a callback), and an accessor or a constructor are not found.

**A new worktree** starts from the index of the repository's worktree that was indexed last: only the files that differ
are read again, and the vectors of the on-device model are kept. On Cal.com (4,466 files) the first brief takes about
1 second for it, or 2.4 with vectors, instead of the 6 to 7 seconds a full build takes there.

## Notes agents saved

What an agent saved with `rigour_remember`, for this repository or for all of yours (`scope: user`), reaches the next
agent's briefing without it calling `rigour_recall`:

- a note that names a file of the task, its folder or an identifier the goal or the edit uses, or that shares two or
  more words with the goal, is given: up to two for a task, one for a file, cut to its first sentences when it is long;
- the others are named by title in one line, since a note is often worded differently from the task. The agent reads
  one with `rigour_recall`.

```text
3. [note] Wrap partner calls in withRetry; never hand-roll backoff. ("retry_policy", saved by an agent here on 2026-12-01)
4. Other saved notes, by title: `money_units`, `date_handling`. Read one that fits this task with rigour_recall (key). (saved by agents)
```

**A note is not a lesson.** A lesson was confirmed by a person or by what happened after a merge; a note is what one
agent wrote down. So a note is marked `[note]` with who saved it and when, comes after the team's own word, never blocks,
and the briefing's first line says to check it against the code. The two are kept apart where they are stored, too:
`rigour_recall` and `rigour_forget` work on the notes, never on a lesson. A note holding a credential is not served, nor
one that is JSON (state an agent saved for itself), nor user notes under `RIGOUR_USER_MEMORY=off`.

**One memory for every worktree.** The notes are in the git directory the repository's worktrees share
(`.git/rigour/memory.json`), so what an agent saved in one worktree, or in a folder of it, is in the brief of the next.
Lessons, dismissals and learned rules are shared the same way unless the team commits them
([Security](./SECURITY.md#in-the-git-directory)). Earlier versions kept a copy per worktree: those are taken in the first
time the notes are used. Where two worktrees had different words under one key, the newer is the note, and
`rigour_recall` with that key shows the older too. `rigour doctor` says where the memory is and how much of it a brief
can use.

**A note the team approved.** A note saved for the team (`scope: team`) that a person then shared in Studio is the
team's word: it is marked `[approved]`, comes before what agents noted, and takes the place of an agent's own note under
the same key, whose title is still listed. It is given in the repository it was saved in, on every machine:

```text
3. [approved] Outbound calls time out after 10 seconds. ("timeouts", approved by the team on 2026-12-20)
```

With a [team database](./TEAM_DATABASE.md), what the team approved and decided is fetched when a session starts, in the
background: the session's first prompt is answered with what this machine had already, and never waits. So the first
brief on a machine that never fetched has nothing of the team's yet (through the `rigour_brief` tool it waits up to 8
seconds). When the database cannot be reached the brief says nothing of it, and `rigour doctor` says when and why.

## A repository with no record yet

A repository Rigour has never reviewed has no lessons and often no rules that name the task's files. The briefing then
says what the repository itself already holds, with no model and no network, every item cited:

- **How it builds and tests.** The package manager (`packageManager` in `package.json`, else the lockfile: pnpm, yarn,
  bun, npm; npm when there is neither) and the scripts named like `build`, `test`, `test:unit`/`test-unit`, `lint`,
  `typecheck` and `format`, as commands (`pnpm run test`). When every one of the task's files sits in a package of its
  own below the root, that package's scripts too. Without a `package.json`: `cargo` for a `Cargo.toml`, `go` for a
  `go.mod`, the `build`, `test`, `lint`, `check` and `format` targets of a `Makefile`, `pytest` when `pyproject.toml`
  names it. Cited to the files read (`package.json scripts, pnpm-lock.yaml`).
- **Past fixes here.** The newest three commits whose subject says fix or revert (a dependency bump aside) and that
  touched the task's files, by short hash, subject and date; when none did, those in the files' folders, said to be the
  folder's. They are listed, not learned: `rigour learn <hash>` turns one into a rule when a person decides to.
- **What usually changes with them.** The files most tied to the task's files in history: changed in the same commits,
  ranked by how many of those commits against how often the file changes at all, so a lockfile that changes with
  everything ranks below the test that changes with these files alone; at least twice, and in at least one in twenty
  of the commits that touched the task's files.
- **The repository's rules, summarized.** From `AGENTS.md`, `CLAUDE.md`, `REVIEW.md`, `.github/copilot-instructions.md`,
  `.cursor/rules`, `.cursorrules` and `CONTRIBUTING.md` (root, `.github/` or `docs/`): the rules that ask something
  (must, never, always, do not, should, avoid, prefer, make sure, please) or share two words with the goal, strongest
  and most relevant first, each served as the sentence that asks, at most 160 characters, cited to its file and line
  (`CONTRIBUTING.md:264`). A rule that names a path is about that path, so it is served whole when the task touches
  it and never as advice for any task; a rule that only says to run a command the briefing already gives is left out;
  none is marked `[must]`, since a summary names nothing a change can be held to.

History is read once per briefing: the last 2,000 commits, merges left out, and a commit touching more than 50 files
(a formatting sweep, a rename) does not count. Which of the task's files it is read for: the ones given (up to five),
else the likeliest one the goal points at.

## The goal and the files

A briefing is read from the repository's top, wherever in it the agent or the command starts, so a session started in
a subfolder is briefed with the same rules and lessons, and the same `rigour.yml` switch, as one started at the root.

The goal is what the task is for: the prompt that started it (the hook), the argument or tool parameter (`rigour brief`,
`rigour_brief`), else the pull request's title and description (`rigour brief`, when `gh` can read them within five
seconds), else the branch name. The files are the ones given, else the branch's own changes and the tracked files whose
path names a word of the goal, likeliest first: by how many of the goal's words the path names and how often the last
2,000 commits changed it, a test or fixture just after the code it shares a name with; a file the commits whose subject
shares the goal's words kept changing counts too. The name of a default branch (`main`, `master`, `trunk`, `develop`,
`next`, `dev`) picks no files: on it, with no goal, the briefing gives the commands and rules for any task.

## Getting it

| Agent | How |
| --- | --- |
| Claude Code | `rigour setup` installs it (`--no-brief` leaves it out); `rigour hooks init --brief` adds the briefing to Claude Code's hooks: each file's first edit is briefed by the credential-scan hook that already runs before every tool (`--brief`, one process for both), or by an edit hook of its own (`rigour hooks brief-file`) when that scan is off; the prompt that starts a task by a prompt hook (`rigour hooks brief`); a shortened context and a subagent by `rigour hooks run --tool claude` |
| Codex | `rigour setup` installs it, for `~/.codex` or a repository's `.codex/`; it runs once you [trust the hooks](./AGENTS.md#codex) |
| Cursor | `rigour setup` installs it: on `beforeSubmitPrompt` and `preToolUse`, with the must rules alone at `sessionStart` too |
| Any agent with MCP | `rigour_brief` with `files` and no `goal` before editing them (the team's word on each), or with a `goal` for the task as a whole |
| A person, a script, any agent with a shell | `rigour brief [goal] [--files a,b] [--json]` (the JSON holds the goal, the files, the items and `text`, exactly what the plain output prints) |

Every briefing is recorded on the [task thread](./THREAD.md) (`brief`: how many items, their ids, the files), so a later
review can be read against what the agent was told.

## Cost

The edit briefing rides on the credential-scan hook that already runs before every write, shell command and read, so it starts no process
of its own. Measured on Rigour's own repository (1,023 files, median of 9 runs): the scan alone 336 ms; with the
briefing, a file's first edit in a session 457 ms (+121 ms) and every later edit 358 ms (+22 ms, the check that the file
was already briefed). With the credential scan switched off, the edit hook of its own starts a process, about as long
as the scan alone, before every edit. When the team's own word on a file leaves room, a file's first edit also reads
the last 2,000 commits: on Vite (10,061 commits, 3,061 files) that `git log` takes about 0.25 s, and `rigour brief`
with a goal takes about 2 to 2.5 s end to end on a shared machine (7.5.1 took 1.5 to 2.4 s there), most of it starting Node.

An edit that declares no function or class does not open the index and costs what it did. One that does looks it up in
about 25 ms, on this repository, Rails and Cal.com alike. After an edit the index takes the file in: 25 to 30 ms on Rails
and Cal.com (19,600 and 13,600 entries), 90 ms here, and up to 150 ms where the file itself is large; the size of the
repository, and vectors in the index, add nothing (median of 9 runs). A prompt that starts a task takes 0.3 to 0.6 s
more, and about a second more again when 150 files changed since the last one; any other prompt only reads what the
session was told. Building the index takes 3 s here, 2.5 s on Rails and 6.5 s on Cal.com (4,466 files), once.

## Before an agent's own review

When you start `codex review`, or `/review` in Codex, or `/code-review` in Claude Code, the briefing is about the change under review and not about a
task: the rules for its files, the lessons and settled points on them, and the notes the team approved, up to 20 items in
at most 5,000 characters, each to check the change against. It does not count as the session's briefing. What it covers and
what it cannot reach is under [Claude Code](./AGENTS.md#claude-code) and [Codex](./AGENTS.md#codex).

## Off, and the kill switch

`rigour setup` installs the briefing hooks (the prompt hook, and `--brief` on the credential-scan hook) unless it is
run with `--no-brief`; `rigour hooks init` installs them only with `--brief`. Where they are installed,
`brief.enabled: false` in `rigour.yml` (the team) or `RIGOUR_BRIEF=0` (the person) stops every briefing, the hook,
`rigour brief` and `rigour_brief` alike.

## What it is not

It is deterministic and local: no model call, nothing uploaded. It only says what the team's own rules and verified
lessons, the notes agents saved, the repository's code, manifests and git history say; it does not invent advice. Whether a briefing makes an agent's work need fewer review rounds is not yet
measured on live use; see the release note.

A briefing knows the task's files only when they are given, the branch has changed them, or the goal names them. At
the very start of a session, on a new branch, that is often only the goal's words, and the files are a guess: the past
fixes and companion files are those of the likeliest guess, named in the item's citation. It is as good as the team's
recorded knowledge: a team with few verified lessons gets mostly its written rules, its commands and its history.
