# What only a person decides

An agent works with the same files you do, so it could dismiss the finding that holds it, approve its own lesson, or turn
off a check in `rigour.yml`. Rigour lets it write those files and does not count what it wrote. These count only when a
person made them:

| Decision | How a person makes it |
| --- | --- |
| A finding is not a bug | `rigour dismiss <key> --reason "…"`, or Studio |
| A lesson is right, wrong or not a rule; how far it reaches; its wording; a compiled check runs or stops | `rigour learn-reviews --promote`, `--reject`, `--not-a-rule`, `--take-back`, `--scope`, `--use-wording`, `--approve-check`, `--withdraw-check`, or Studio. An approval in a pull request thread counts as [before](./REVIEWER.md#how-it-learns) |
| A correction of an agent's work is a rule | A yes to the question Rigour asks about it |
| Something the team does alike is how it wants it | A yes to the question Rigour asks about the [habit](./HABITS.md) |
| A setting lets more through than your team's does | `rigour allow <setting>`; a setting you change in Studio is allowed with it |
| A written rule may be broken here, or is loosened | [Team rules](./RULES.md#accepting-a-break) |
| A must rule nothing can check gets the wording an agent proposed | A yes to the question ([how](./RULES.md#a-rule-nothing-can-check-worded-so-that-something-can)) |
| Report-only, once Rigour blocks here | `rigour setup --report-only` |

The commands ask you to type a word at your terminal. They refuse in a shell that Claude Code, Cursor's agent, Codex,
Gemini CLI or Cline runs, and where there is no terminal to answer at. Studio refuses when an agent started it, or
when it was not started at a terminal. A yes given in Claude Code's own prompt counts when the session's transcript
holds the call that asked.

## What waits for you

Everything Rigour has to ask you is one list, the same from every worktree of the repository: `rigour answer` in a
terminal, and *Needs you* on Studio's *This week* page, above the findings an agent left open. Each question says what it
rests on and what a yes puts in place, and takes a reason with the answer. An answer in one place settles it in all.

## When an entry in a file counts

An entry in `.rigour/dismissed.json`, `.rigour/dismissed-review-items.json`, `.rigour/review-lessons.json` or
`.rigour/compiled-checks.json`, or a looser setting in `rigour.yml`, counts when one of these is true:

- **Your team has it**: it is at the commit your branch left main at. On main itself, it is in what you last fetched
  (`origin/main`), or committed when there is no remote.
- **You decided it on this machine.** Rigour keeps a record outside the repository, in your Rigour home, one for all of
  the repository's worktrees.

So a teammate's dismissal counts once it is merged. One on a branch of theirs that you check out does not, until you
confirm it. When Rigour finds an entry that does not count, it says so once, with the command that makes it count.

Making a setting stricter always counts, whoever does it. So does a change whose direction Rigour cannot tell, which it
names. If you edit `rigour.yml` by hand to loosen something, run `rigour allow` after it: Rigour cannot tell your editor
from an agent's.

What was already there the first time this version looks at a repository is taken as yours, so an upgrade brings nothing
back.

**In CI** nothing changes: the checkout is read as it is, since no person is there. `rigour review --independent --base
<ref>` is what holds a pull request to the base's settings and dismissals.

## What it does not stop

This keeps an agent from deciding for you in passing. It is not a wall: an agent running as you can write to your Rigour
home, or start a shell without the variables that name it. It does not check:

- the text of a lesson a person approved, if an agent rewords it in the file, or a lesson an agent deletes;
- evidence that is not a person's decision, such as review points: the same point raised by several people still makes a
  lesson on its own, on a person's machine ([how it learns](./REVIEWER.md#how-it-learns));
- your own `settings.json` in your Rigour home, when it is edited by hand rather than with `rigour settings`;
- on main with no remote, what an agent has committed there.
