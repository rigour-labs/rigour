# The approved plan

You approve a plan, the agent does it, and a round of fixes later the change holds a rule you never asked for. Rigour keeps the plan you approved and holds the work to it: an edit outside it waits for your yes, and at the finish the agent has to list what it added and prove it with tests. No model is asked anything.

Until you approve a plan, nothing here does anything.

## Approving a plan

| Where | How |
| --- | --- |
| Claude Code's plan mode | Approving the plan there is the yes. Rigour looks for it in the session's own transcript, since an agent's shell can write what a hook is told; where it does not find it, it asks you once more. |
| Any agent | The agent writes the plan in Markdown and runs `rigour plan propose <file>`. It holds nothing until you say yes: in Studio, with `rigour answer` in your terminal, or in the chat with the code Rigour shows you. In Claude Code the agent can also ask you with its own question tool, in Rigour's exact words. |
| Your terminal | `rigour plan set <file>` |

An agent cannot approve, end or add to a plan. The commands that do refuse an agent's shell, and the code that answers a question in the chat is shown to you and kept out of what the agent reads. In Cursor nothing can be shown to you alone, so there you answer in Studio or a terminal.

What Rigour reads in a plan, written as people write them:

- **Steps**: a numbered list, a checklist, or headings. A plan without steps is one step.
- **Files**: paths, folders and globs, in backticks or plain, from the top of the repository, absolute, or short (`job.ts`, `sync/job.ts`) when that fits at most five files. A file the plan only refers to ("follow the pattern in `src/queue.ts`") is not one it changes. A step about dependencies may write the manifests.
- **Proof**: a `Proof:` or `Tests:` line under a step, or a section called Tests, Verification or Done when.
- **Not included**: a section called Out of scope, Not included or Non-goals, and "do not touch `src/api/`" anywhere. When a sentence can be read both ways, the file counts as one the plan changes.

A plan in which Rigour finds no file stops no edit. It says so when you approve it, still reminds the agent, and still checks new behaviour at the finish.

## How long it holds

The plan belongs to the branch, in every session and every agent, through every round of fixes, until the branch is merged, you end it (`rigour plan end`), or you approve another. A branch made from it takes the plan with it, a new name keeps it, and so does a commit on a detached HEAD. Bringing the main branch in does not end it. On the main branch, which is never merged, a plan from plan mode holds the session it was approved in, and goes with the branches that session makes; with another session's only when that is made within ten minutes.

**A new plan replaces the one in force.** A small plan for a round of fixes holds that round to the small plan: a file only the earlier plan named is asked about again. A plan that says it "adds to the approved plan" keeps both, and one that names no file keeps the earlier plan's files.

It is kept with your other decisions under `~/.rigour`, never in the repository.

## While the agent works

- **At each prompt** the agent reads the plan in at most 700 characters: the goal, the step in hand, the files, what is not included. Before its first edit of a file, that file's step and proof. The plan again after its context was shortened, and for a subagent.
- **An edit outside the plan is stopped before it is written.** Claude Code asks you in its own prompt, and allowing it puts the file in the plan. Elsewhere, and in Claude Code's modes that ask nobody, the edit is refused and the question waits for you. What the plan leaves out is named as that.
- **One yes is for what it names.** When one reason needs several files the agent asks for them together: `rigour plan add <files> --why "<reason>"`.
- **What only follows from the plan is never asked about**: tests, snapshots, lockfiles, changelogs, generated and ignored files, a barrel (`index.ts`, `__init__.py`) that only passes on what is in its folder, the same translation catalogue in another language.
- **A file a shell command wrote** outside the plan is told right after, and the agent has to undo it or ask.
- **Size**: a plan of more than 4 steps or 15 files is said to be likely too big for one review, with where to cut it. A round that passes 400 changed lines or 10 files since the plan was approved or the last push is said once, and again at each doubling. Tests and generated files are not counted. Size never blocks.

## At the finish

Before the agent finishes and before it pushes, it has to settle:

1. **Files outside the plan** that an agent wrote and that are still in the change. What no agent was seen to write, your own edits or a colleague's commits you pulled, holds nobody: you are told of it.
2. **New behaviour it did not list.** The agent lists what it added with `rigour plan behaviours <file>`: each behaviour, its step, the line that does it, and its test (`rigour plan behaviours --help` shows the form). Rigour reads the change for conditions and early returns, limits, defaults, filters, flags and public functions, and names each line the list does not account for. It also names a new lock, state a module or a class keeps between calls, a cache, a loop or helper that tries again, a timer or a wait, a thread or other background work, and a package the repository neither declared nor imported, unless the plan's own words ask for it ("no cache" does not). A new file counts as one behaviour, and so does a new function; code that moved or was renamed counts as none.
3. **Behaviour no step asks for**, listed as `extra`: you decide whether it stays.
4. **A test that proves each one.** Rigour runs it twice, without the change and with it, each time in a fresh copy of the repository outside your checkout. The copy has a git folder of its own, so nothing is written in yours; only where your repository has git filters of its own, or objects it has not fetched, is it a worktree of yours. It has to fail without and pass with. A rule, something that makes what already worked act differently, also needs a test of ordinary work that passes both times, from a test file that loads without the change. Code in a file the change made had no ordinary work before, so there such a test only has to pass with the change.

| Result | Means |
| --- | --- |
| proven | Passes with the change, fails without it |
| weak proof | Fails without the change only because what it imports is not there yet, as for any new function. Noted, not held |
| not proven, held | No test, a test that fails, or one that passes either way |
| not proven, not held | It could not run: nothing here can confine it (below), no runner installed, over the time limit, a repository without tests, a test that needs files git ignores or does not load with or without the change, a package that tests with another runner. The reason is said, and it is left to you. A test that was never started is tried again at the next finish; one that ran and could not tell is not |

vitest, jest, Node's own test runner, pytest and unittest are run, with what is installed; nothing is downloaded. Python tests run with pytest where the project's Python has it, else with unittest, from the nearest folder with a `pyproject.toml`, `pytest.ini`, `tox.ini`, `setup.cfg` or `setup.py`. They get none of your secrets, no network and no folder but their own ([Security](SECURITY.md)): a test that needs those is said not to have run. macOS can confine a program so, and Linux can once bubblewrap is installed. Elsewhere, Windows included, Rigour starts no such test by itself: `rigour plan check` in your own terminal runs them, and the result counts at the finish. The same goes where an agent's own sandbox does not let Rigour confine a test inside it: the test is not run open instead, the result says what the system answered, and the next finish tries again.

The stop hook holds an agent for this three times at most, counted with the review's own holds. Then it lets it finish and tells you what stayed open. An agent's push is held until it is settled or you end the plan; your own push is only told. You are also told (in Cursor by the agent, at your next message), once per result, what waits for your answer, which steps nothing was done for, and every new sentence people will read (labels, messages, translations, documentation), so a wrong label is in front of you. Rigour does not judge the sentences.

Studio's *This week* page shows the plan in short, and `rigour plan` shows all of it at any time. `rigour plan check` runs the finish now, and `rigour plan show --markdown` gives it for a pull request's description.

## Settings

| Setting | Does |
| --- | --- |
| `plan.guard: on \| warn \| off` in rigour.yml (default `on`) | `warn` says and never stops; `off` reads no plans. A looser value counts once it is on the main branch, so an agent cannot loosen it in its own change |
| `plan.warn_lines`, `plan.warn_files` | The size marks: 400 and 10 |
| `RIGOUR_PLAN=off` or `warn` | One person's own choice |

The settings are read when a plan is approved and stay with it. In report-only mode ([TEAM_SETUP.md](TEAM_SETUP.md)) a plan only warns.

## What it does not catch

- A wrong decision inside the plan. It holds the work to the plan, not the plan to good sense.
- A test that checks the wrong thing. It has to fail without the change; whether what it asserts is right is for you to read.
- Whether a sentence is true.
- A file a shell command writes, before it is written. It is told right after.
- What an agent without hooks writes, or a command that goes on in the background. You are told at the finish or the push that no agent was seen to write it.
- A behaviour the agent lists under a step it does not belong to. The list shows the step beside it.
- New behaviour in languages other than JavaScript, TypeScript and Python, and in them what none of the signs above shows, such as two calls in another order, or a job handed to a queue that was there.
- A lock, a retry or a package inside a new file or a new function: it is part of that one behaviour, and shows when you read it.
- A test in a monorepo that reaches the changed package through its installed copy: both runs use your checkout's, so it says it could not tell.
