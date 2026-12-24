# A change that reaches another repository

A change reaches another repository through a name both use: an event key, a topic, a route, a table or a column, a flag. Rigour
follows the names a change touches to where the same owner's other repositories use them, and says so where the agent and the
reviewer already look. It needs no setup, asks no model, only reads the other repositories, and never blocks: two repositories can
share a name by chance.

```text
This change reaches other repositories (advice, never blocks):
    `gift_wrap_note` is gone, now `gift_wrap_message` (src/orders.js:3), and is still used in warehouse/jobs/pack.py:2
    `ribbon_colour_code` (src/orders.js:9): no other end found. The names around it have theirs in warehouse/jobs/pack.py:4
    Read 11 repositories beside this one, 2 on this feature's branch and the rest on the default branch as last fetched.
```

## When it says something

| Moment | What it says | Where it looks |
|:---|:---|:---|
| Before an edit that takes out or brings in a shared name | Where that name is used, once in a session | Checkouts beside this one |
| Before the agent says done | Names taken away that are still used elsewhere, and names with no other end. Claude Code gets it as context; Codex and Cursor as one more prompt, the only way either hears anything at that moment. Once in a session | Checkouts beside this one |
| Before `git push` | The same | Those, then GitHub |
| `rigour review`, `rigour_review` | The same, then names brought in that another repository has, or that only its branch of the feature has (one side has to ship first). Ten lines at most (never with `--independent`, `--diff` or `--files`) | Those, then GitHub |
| `rigour review --reviewer`, and the review after a push | The judge gets both ends of each name with the lines around them, and one question: do the side that writes it and the side that reads it agree on the name, the type, and when and where it is sent? | What the review found |

It says nothing in CI, which has one repository checked out, and nothing when nothing crosses.

## What it reads

- **Which names.** Text in quotes, tables in SQL and Looker views, keys and `name:` values of data files, and snake_case keys and
  properties in JavaScript and TypeScript, on the lines the change adds and removes. Left out: a name made only of words everyone uses
  (`created_at`, `content_type`), a method a library has, the database's own functions, tests, generated files, imports, styles and
  package files. A name used in more than a third of the repositories read (four at least) is the organization's vocabulary, not a
  contract, and so is a new one that three others have. A column says nothing without its table: it is named only when it is taken away.
- **Which repositories.** The folders next to this checkout whose `origin` has the same host and owner, an ssh alias read as the host it
  names. Never one of another owner, another [profile](PROFILES.md), or with no `origin`.
- **Which branch.** In each repository, the branch with this branch's name, or with the same ticket (`ACME-204`) in its name or its
  commits from the last 120 days. Where there is none, a review and a push look through the same author's branches of the last 45 days for
  one that brings in the same names. The branches of one feature are read together, so a gap between two of them shows from either side. Work
  not committed counts where such a branch is checked out. Any other repository is read as its default branch was last fetched.
- **GitHub.** Names with no other end on this machine are looked for with `gh` in the owner's code: eight at most in a run, kept for a
  day. GitHub searches default branches only, files under 384 KB, in the repositories you can see, and answers ten code searches a minute.
  Under `RIGOUR_OFFLINE=1` it is not asked, unless it is your own server ([GATEWAY.md](GATEWAY.md)).

"No other end found" means none in what was read, which the last line names. It does not mean nobody uses the name. When a repository
could not be read in time, the last line says which, also when nothing was found.

A name whose line was only edited is not listed: most often it still means what it did. The reviewer is asked about it.

## What it does not see

- A name put together while the code runs, or changed on the way (`wrap_note` read as `wrap_note_text`).
- A short or common name, and one word on its own.
- What is outside code: a tag manager, a vendor's settings, a dashboard.
- Whether the two ends agree. That takes reading both, so only the reviewer is asked.

## What leaves the machine

The checks here run on your machine. The reviewer's judge is given the lines around each other end, so with a hosted model those lines of
the other repository go to the same vendor that reads this change. The names searched on GitHub go to GitHub.

The value of a secret is not read as a name: nothing from a file that keeps them (`credentials.json`, `.env`, a `secrets.yaml`), no text in
quotes after a key like `password` or `token`, on its line or under it, and nothing from a line Rigour's secret scanner stops at. A
passphrase in code under a key that does not say what it is cannot be told from a name.

A repository beside this one may be private when this one is not. What Rigour says here is for you and your agent, and the agent is told to
keep it out of anything public; a judge's finding may name a line of the other repository, so read it before you post it.

## Turn it off

```yaml
review:
  other_repositories: false
```
