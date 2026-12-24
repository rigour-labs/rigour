# Rules your team wrote

Your team's rules live in `AGENTS.md`, `CLAUDE.md`, `REVIEW.md`, Cursor rules (`.cursor/rules`) and
`.github/copilot-instructions.md`. Agents read them and forget them. Rigour holds a change to the ones worded as
orders, without a model of its own, and says plainly which ones nothing checked.

```bash
rigour rules          # every rule: what breaking it does, and how it gets checked
```

## What stops the work

A rule stops the work when it is worded as an order: *must*, *must not*, *is forbidden*, or a sentence that opens with
*never*, *always* or *do not*. Anything else is advice, which is only said. *Every*, *only* and *required* do not make a
rule an order by themselves, and neither does a sentence that states a fact ("the cache never expires").

A person can set any rule to `stop`, `warn` or `off`, in Studio (Governance, *Rules your team wrote*) or with
`rigour rules set <id> stop|warn|off|default`. It is written to `rigour.yml`, for you to commit:

```yaml
rules:
  1a2b3c4d5e:
    mode: warn
    rule: Never use `as any`; write the type.
```

A rule's words are changed in its own file, since every agent reads that file too. A reworded rule has a new id and
follows its wording again.

## How a rule is checked

| How | Which rules | What the answer is worth |
| --- | --- | --- |
| **By its words** | It bans something by name and the sentence ends there: "Never use `console.log`", "Use `safeParse()`, never `JSON.parse()`", "Never import `lodash`", "Never commit `.env`" | Exact for that name: a break is an added line that uses it. An alias or another way to do the same thing is not seen. |
| **By asking the agent** | It names a file, folder or identifier the change touches, but needs judgement: "Every job in `src/jobs/` must take `withLock()` before its first read" | The agent's own word. It must quote a line of the change that Rigour finds there, but the agent wrote the change and can be wrong. It is shown as the agent's answer, never as a check. |
| **Not at all** | It names nothing Rigour can match to a change: "Every feature must have tests", or only a folder as wide as `src/` in passing. The review counts these | None, unless a person sets it to `stop` (the agent is then asked on every code change), or the [AI reviewer](./REVIEWER.md) is on. |

A condition or an exception anywhere in a rule ("in handlers", "unless", "except in tests"), or a heading above it that
names one part of the code, leaves it to the second way: its words alone could stop a change it was never meant for.
"Do not edit `src/generated/`" is asked too, since running the generator changes that folder as well.

The agent answers with:

```bash
rigour rules answer <id> --verdict kept|broken|not-applicable --quote "<a line of the change>" --note "<what it checked>"
```

The answer holds until a file it is about changes.

## A rule nothing can check, worded so that something can

In 11 public projects, half of the must rules (225 of 447) name no file or code. Rigour runs no model, so the agent you already use reads
the code and words such a rule again, and you decide:

```text
Customer messages must never hold internal details.
Every message in `src/messages/` must go through `publicText()`, so that it holds no internal details.
```

- **When it is asked.** As an agent finishes with nothing left to settle, it is asked about one such rule: one from a
  rules file of a folder it changed, or one that shares words with its change. At most one a day in a repository, each
  rule once, never while an earlier wording waits for you, and never in a report-only week or where `ask_agent` is off.
  To start it yourself, `rigour rules` marks these rules; ask your agent to run `rigour rules word <id>`.
- **What the agent does.** It proposes a wording with `rigour rules word <id> --as '…'`, or says with
  `--judgment '<why>'` that no file or code settles the rule. That is remembered, shown in `rigour rules`, and not asked
  again.
- **What is refused.** A wording that still names nothing Rigour can match to a change, names a file or code that is not
  there where the rule applies, is no longer an order or says *should* where the rule did not, or would be more than that
  one rule in its place. Rigour does not judge whether the new wording asks the same thing. It says when the number of
  orders differs, and shows you both.
- **What you see.** The old words, the new ones, what they name and in how many files, and how many of the last 50
  commits they would have stopped or asked about. A rule about a wide folder is asked about often: that count tells you.
- **Your answer.** In the chat, with `rigour answer <id> yes|no`, or in Studio. A no is final. A yes changes that rule in
  its file, with its marker, indentation, wrapping and line endings kept, and leaves the change for you to commit. What
  hangs under the rule (nested points, an example, a *Why*) stays. If the rule's words changed since, nothing is written
  and the question is withdrawn.

Rigour does not offer this for a rules file git does not track, one that says it is generated, one in a vendored folder,
or a link to a file outside the repository. A new wording most often names a folder or a function, and is then checked by
asking the agent, whose answer is its own word. Only a ban by name is checked by its words.

## When one is broken

| Moment | By its words | Asked of the agent |
| --- | --- | --- |
| After an edit | The edit check reports the line ([when it blocks](./AGENTS.md#what---block-changes)) | Nothing yet |
| The agent finishes (Claude Code, Cursor) | It is held, with the rule and the line | It is held until it answers, at most five rules at a time. `broken` holds it like any break |
| A push | Blocked | Blocked when the agent answered `broken`. A rule nobody answered is named as not checked, and the push goes on |
| `rigour review` | Fails | The same, and it lists the rules that rest on the agent's word and those not checked |
| A review in CI or with `--independent` | Fails, reading the rules as they are on the base | Not checked: an agent's word counts only on the machine that asked it |

The agent is held at most three times in a row, as for any finding, so a broken setup never traps it. After that it can
finish, and the push still refuses a break. Moved lines are not new breaks. `gates.team_rules.ask_agent: false` stops the
questions, and `gates.team_rules.enabled: false` turns all of this off.

## Accepting a break

Sometimes breaking the rule is right. A person accepts it, for that line, with a reason:

```bash
rigour dismiss <key> --reason "the vendor's callback has no type"
```

It shows the rule and the line, and asks at the terminal. Studio's *Needs you* list does the same. The reason, the
person's git email and the line go to `.rigour/rule-overrides.json`: commit it with the change. If the line changes, the
rule holds again.

An agent cannot do this for a person in passing:

- the command refuses in a shell Claude Code, Cursor's agent, Codex, Gemini CLI or Cline runs, and anywhere there is no
  terminal to answer at;
- Studio refuses when an agent started it, or when it was not started at a terminal;
- an entry written straight into `.rigour/rule-overrides.json`, or a mode loosened in `rigour.yml`, counts only once it
  is on the base branch, or when Rigour's own record outside the repository (`~/.rigour`) says a person made it here.

An agent can also edit the rule itself. On its own machine the edited file is the one read, so the push and the review
name every must rule the change took out or reworded, for you to look at. A wording you said yes to is not named on your
machine; a check without your record, as in CI, still names it.

This guards against an agent deciding for you, not against one set on it: a program that runs as you can write what you
can. The check that a change cannot talk its way past is the one that reads the base alone:
[`rigour review --base origin/main --independent`](./CONFIGURATION.md#a-branch-cannot-loosen-its-own-review). There, an
accepted break counts once it is merged. For the same reason, a teammate who checks out the branch before then is told
about the break again.
