# Sharing lessons through a team database

Rigour keeps what your agents learn in a local SQLite store on each machine. A team database is an optional PostgreSQL database that lets those lessons reach your teammates' agents. Without one, everything stays on the machine where it was learned.

This page covers what is shared, how a lesson gets approved, how to set the database up, how to check it works and how to stop.

## Join an existing team

Your team already shares lessons and you are new to it. Nobody can add themselves: a login and a membership are what
let the database check who you are, so the first step is always your team's Rigour administrator: whoever set up the team database.

1. **Ask the administrator for three things**, sent privately (a password manager or your team's secret store, never
   chat or the repository):
   - your own connection URL, with a login made for you;
   - your three ids: organization, team and actor;
   - the team's repositories, for example `github.com/acme/*`.

   The administrator creates your login and membership as in
   [step 2](#2-create-a-login-and-a-membership-for-each-person), then runs `rigour team init-schema` once, which grants
   your new login the tables.
2. **Install Rigour**: `npm install -g @rigour-labs/cli`.
3. **Connect this machine**, once:

   ```bash
   rigour team configure \
     --database-url '<your URL>' \
     --organization <id> --team <id> --actor <id> \
     --repositories 'github.com/acme/*'
   ```

   If you also work for another company on this machine, use a [profile](./PROFILES.md) instead, with the same values
   and `--database-url-command` reading the URL from your keychain, so each company's team stays apart.
4. **In each clone of the team's repositories**:
   - `rigour setup`: plain, not `--team`. The team's configuration is already committed, so it changes no tracked file.
   - `rigour team doctor`: expect `connectivity: online`, your role under `permissions`, and `reviewDecisions: ready`.
     Each other message is explained in [When something fails](#when-something-fails).
   - `rigour team sync`: brings in the lessons and decisions the team already shares.

To see how a lesson then reaches you and every teammate, follow one review comment through a team in
[A team's knowledge, from one review to every agent](./TEAM_WALKTHROUGH.md).

Your brief may be empty at first. It carries the lessons a person on the team has approved, and fills as they do. If
your role is `member`, your own decisions on review lessons show as `held` in a sync: only an `sme` or `owner` sends
decisions for the team.

## What you get

- **Shared conventions.** When an agent saves a memory with scope `team` (through the `rigour_remember` MCP tool), it becomes a team candidate. Once a person approves it in Studio, every teammate's agent receives it. Saving the same key again with a new value, while its candidate still waits on a person, replaces that candidate: the old one is marked superseded (in the team database too) and the new one links to it, so Studio never shows both (except across remote forms in the direction noted below).
- **What a save tells the agent.** `rigour_remember` with scope `team` sends the candidate right away and reports what happened to that candidate: sent to the team database; already there (saved from another checkout); held, with the reason; `NOT SENT YET` when the team database had not confirmed it in time; or `NOT SENT` with the reason (the sync failed, or the database refused it). An agent on a clone that is about to be discarded can report it, or run `rigour team sync` until it says sent. A candidate not yet sent lives only on that machine.
- **An SSH checkout sees what an https clone saved.** A checkout whose origin is an SSH remote or host alias (`git@work-forge:acme/api`, resolved through `~/.ssh/config`) also finds the lessons an https clone of the same repository filed, such as candidates a cloud agent saved, and can share, drop or replace them from Studio. Stored rows keep the id they were filed under; nothing is moved. Limits: it works in that direction only (an https clone does not find what an SSH checkout filed); an https origin that carries a credential (`https://x-access-token:…@github.com/acme/api`) files under its own id, which no other checkout matches, so give cloud clones a plain https origin; an alias whose `HostName` is a different SSH endpoint (`ssh.github.com`) is not matched. Name the repository in the team's list by its real host (`forge.example.com/acme/api`, as `rigour team configure` suggests), not by the alias.
- **Your own lessons on every machine.** With `--sync-personal`, your personal lessons are also stored in the database. Only you can read them back.
- **Optional search by meaning.** With pgvector, `rigour_recall` and `rigour_context_scope` also return team lessons that match the task by meaning, not only by keyword. See [Search by meaning with pgvector](#search-by-meaning-with-pgvector).

What it is not: the team database does not hold `rigour.yml`, findings, review results or code. Team settings live in the committed `rigour.yml` (see [Team setup](./TEAM_SETUP.md)).

## How a lesson reaches teammates

A lesson has a visibility (`personal` or `team`) and a state (`candidate`, `validated`, `promoted`, `rejected`, `superseded`). Teammates receive a lesson only when it is both `team` and `promoted`. The database enforces this with row-level security, not only the client.

| Lesson | How it starts | Who can read it in the database |
| --- | --- | --- |
| Fix lesson (an agent fixed something Rigour reported) | `personal`, `candidate`; becomes `validated` once fixes of the same kind land in two different files | Only its author, and only if sent with `--sync-personal` |
| Memory saved with scope `team` | `team`, `candidate` | Its author, and every `sme` and `owner` of the team |
| Memory approved in Studio | A new `team`, `promoted` copy of the candidate | Everyone in the same organization and team |

To approve a team candidate, an `sme` or `owner` opens Studio (`rigour studio`), goes to **Memory** and clicks **Share with team** on the lesson. **Drop** rejects it, and the drop is sent to the database too, so nobody is offered it again. Approving creates a separate team copy; the original candidate is left as it was. The copy keeps its author's actor; the team database records who shared it (`decided_by`, stamped from the sharer's membership), and Studio shows it as **Shared by**.

**One shared version per key.** Sharing a team memory whose key the team already shares replaces the shared version: in the same step the older one becomes `superseded`, the new copy's `supersedes_id` names it, and both changes go with the next sync; the team database stamps who did it (`decided_by`). The key is the one the memory was saved under, compared exactly: sharing `db` never replaces `db: primary`. Teammates' agents then get only the new text. In Studio, a key with a shared version and a candidate waiting shows both on one card: the shared value, labelled **Shared now**, and each proposal with "Sharing this replaces the shared version". An `sme` or `owner` can share a teammate's correction this way only on a database with this version's rules (below); on an older one the database refuses retiring a teammate's shared version, the sync sets that change aside as `refused by the team database`, this machine takes the team's version back, and Studio's Governance page counts the refusal with the reason, so an owner knows to run `init-schema` again.

**Take back.** A shared team memory has **Take back** in Studio, for an `sme` or `owner` only. Taking it back makes it `superseded` when a newer shared version of its key exists in its repository, and `rejected` otherwise; the team database stamps who did it (`decided_by`), and the change goes with the next sync. Use it to clean up a key the team shares twice. A `member`'s login reads only shared rows, so it never sees a row's new state; instead each sync asks the database which of the shared rows this machine took from it are still shared, and stops giving the others to agents, even where a change this machine made to one was refused.

**A team memory does not reach teammates until a person shares it.** When `rigour_remember` with scope `team` reports "Sent to the team database as a candidate", the candidate has been queued for the database, where its author and the team's `sme`s and `owner`s can read it. Teammates' agents receive the memory only after an `sme` or `owner` clicks **Share with team** in **Memory** and the next sync sends the promoted copy. A candidate is never given to an agent, not even to the agents of an `sme` who holds a teammate's candidate to decide on it. To see the candidates waiting:

- In Studio, **Memory** lists each one with **Share with team** and **Drop**. A teammate's candidate says who proposed it (their actor id). Candidates for the same memory key are shown together on one card, each with its value, who proposed it and when, and its own **Share with team** and **Drop**; two with the same value say so. Sharing one leaves the others as they are: drop those you do not want.
- In the database, `SELECT actor_id, subject, created_at FROM rigour.lessons WHERE visibility = 'team' AND state = 'candidate' ORDER BY created_at;` lists those your login may read: your own as a `member`, every member's as an `sme` or `owner`.

Database roles decide who may write team lessons:

| Role | May read | May write |
| --- | --- | --- |
| `member` | Their own lessons, and the team's promoted lessons | Their own personal lessons, and team candidates of their own: they propose a team memory, correct it (supersede their own candidate) and drop it, but never share one, and never change one once shared or dropped |
| `sme` | Their own lessons, and every team lesson of the team, in any state: members' candidates included | Their own personal lessons, and the state of any team lesson of the team: they share or drop a member's candidate and take back a shared lesson |
| `owner` | The same as `sme` | The same as `sme` |

Nobody reads or writes another person's personal lesson. Sharing (promoting) a team candidate and taking a shared one back stay an `sme`'s or `owner`'s, and Studio offers **Share with team** and **Take back** only to them: to nobody before a team sync has read their role. What the database lets an `sme` or `owner` do, and not do:

- **May:** read every team lesson of the team; share a member's candidate (a new team row under that member's actor, who must be a member of the same team, and only in a decided state: shared, replaced or dropped; a candidate is only ever written by its own author); change the state of any team lesson of the team (drop, replace, take back).
- **May not:** write a lesson under an actor who is not a member of the team, or a candidate under anyone but themselves; change any lesson's id, text (subject), kind, author, organization, team, repository, origin (source), `supersedes_id` or creation time (a trigger refuses it, for everyone); change another person's evidence (the trigger keeps it as it was); delete any team lesson (a login deletes only its own personal lessons, where `DELETE` is granted at all; Rigour's grants do not include it); set who decided (`decided_by` is stamped by the database from the writer's membership, whatever the client sends).

Sharing a teammate's candidate checks that the sharer is a member of the team by the connection's own login (`session_user`), so a login that only reaches the database through another (a pooler that connects as one role and switches with `SET ROLE`) fails closed: that `sme` or `owner` still shares their own candidates, but the database refuses sharing a teammate's. Connect each person with their own login.

Every `sme` and `owner` receives members' team candidates at their next sync and decides on them in Studio, so a candidate no longer waits for its author to share it. A `member` sees no **Share with team** or **Drop** on a teammate's candidate: they never receive one.

**Upgrading an existing team.** These rules need a database whose `init-schema` ran on Rigour 7.0.11 or later: `rigour.meta` records `candidate_review_version` 2 and the lessons policies are named `lessons_read_v2`, `lessons_insert_v2`, `lessons_update_v2` and `lessons_delete_v2`. Rigour checks both, through `rigour.candidate_review_state()`, which any member login may run (a managed host may keep `pg_policies` from them); a login that may not run it falls back to the version key, and `rigour team doctor` then reports `candidateReview: rules not verified`. On an older database an `sme` or `owner` still sees only their own candidates and the database refuses a `member`'s team memories, and Rigour says so: `rigour team doctor` reports `candidateReview: missing`, and Studio's Governance page names the command. An owner runs `rigour team init-schema --database-url <administrator url>` again; it replaces the lessons policies in place and touches no lesson. The first sync after that on each `sme`'s or `owner`'s machine reads the team's lessons from the start, so members' older candidates arrive too, and each member's machine sends again, at its next sync, the team candidates the old database refused.

**Run `init-schema` again for 7.0.11's function fix.** Rigour's trigger functions (the review decision stamp since 7.0.0, and the lesson guard) now run with their `search_path` pinned to `pg_catalog`. Before, a login that may create objects in a schema on its `search_path` (`public`, by default before PostgreSQL 15) could define an operator there that stood in for the built-in one inside them. A database gets the fix when an owner runs this version's `init-schema`, which also stops anyone but a member login from running Rigour's functions.

**Never run an older Rigour's `init-schema` on an upgraded database.** It puts its own lessons policies back beside these (permissive policies add up, so its looser write rule applies again) while the version key stays. Rigour reads the policies, not the key alone: `rigour team doctor` then reports `candidateReview: older rules` and says to run this version's `init-schema` again, which removes them.

**Upgrade every member too.** Clients from before 7.0.11 keep working against the upgraded database, with gaps: they pull only their own and the promoted lessons, and never notice a shared lesson that was replaced or taken back, so their agents keep the old text; and an `sme` sharing a correction from 7.0.10 leaves the older shared version beside it. Rigour 7.0.11 on every machine closes both.

If a `member`'s agent saves a memory with scope `team`, it is sent as their candidate, for an `sme` or `owner` to share or drop. On a database whose `init-schema` ran before 7.0.11 the database refuses it: Rigour sets that item aside, marked `refused by the team database` with the database's reason, sends the rest of the queue, and `rigour_remember` says `NOT SENT` with that reason. Once an owner runs this version's `init-schema`, the member's machine sends it again at its next sync.

## What leaves the machine

Rigour sends a queued lesson only when all of these hold:

1. Team mode is configured on the machine.
2. The lesson's repository has an `origin` remote that matches one of the team's repositories (`--repositories`). A pattern ending in `/*` matches every repository under that owner (`github.com/acme/*`); anything else must match exactly (`github.com/acme/api`). Matching ignores the scheme, any `user@` part and case. An `origin` on an SSH host alias (`git@work-github:acme/api`, with `Host work-github` / `HostName github.com` in your ssh config) is compared as the host the alias names, which Rigour reads with `ssh -G` (it connects to nothing). A pattern with no host (`acme/*`, `acme/api`) matches the owner and repository on any host. The `not one of the team's repositories` message names what was compared.
3. The lesson is `team`, or it is `personal` and `--sync-personal` is set.

With no `--repositories`, nothing is sent. A lesson whose repository is not in the list is **held**: it stays queued, marked `held: <reason>`, and goes with the first sync after you add the repository. `rigour_remember` with scope `team` and `rigour team doctor` say when the current repository is not in the list, and print the command that adds it, with the pattern written as it is compared (an SSH alias resolved). Queued items an earlier version set aside for this reason (`not sent: repository … is not one of the team's repositories`) are held the same way from 7.0.7.

A personal lesson without `--sync-personal`, and a lesson from a repository with no `origin` remote (recorded by its local path, which no pattern names), stay on the machine: marked `not sent: <reason>` and never retried. A later change to the same lesson queues it again and is judged by the rules at that time.

For each lesson that is sent, the database receives:

| Field | What it holds |
| --- | --- |
| `id` | The lesson's id |
| `organization_id`, `team_id`, `actor_id` | Taken from your membership row in the database, not from the client. One exception: when an `sme` or `owner` shares or drops a member's candidate, the row keeps that member's `actor_id` (the database allows it only for team rows of their own team) |
| `repository_id` | A SHA-256 hash of the normalized `origin` remote URL, not the URL itself |
| `visibility`, `state`, `kind`, `confidence`, `source`, `supersedes_id` | The lesson's metadata |
| `subject` | The lesson text, for example the memory's `key: value` |
| `evidence_json` | For a memory: its key, value and when it was shared. For a fix lesson: the rule, the file paths fixed, and up to five examples with up to 300 characters of the finding's detail each. Only the lesson's author changes it |
| `created_at`, `updated_at` | Timestamps |

### Your decisions on review lessons

`rigour team sync`, the MCP server after each tool call, and Studio every 30 seconds also send the decisions you made on
the review lessons of the repository they run in (`.rigour/review-lessons.json`): accepting, rejecting, judging not a
rule, taking a decision back, dismissing, scoping or rewording a lesson, and approving or taking back a check compiled
from one. A later decision supersedes an earlier one under the latest-wins rule below, so a decision taken back before
or after a sync stays taken back for everyone. "Not a rule" and "take back" need a database whose `init-schema` ran on
this version (`review_decision_kinds_version` 2): on an older one they wait unsent, counted as `decisions.waiting`, until
the administrator runs `rigour team init-schema` again, which widens the table in place. They are read from the lessons
file, so a decision made offline or before team mode is sent on the next sync. Each is sent once; the file is read
again only when it changed. The same sync receives your teammates' decisions (see [Your team's decisions on review lessons](#your-teams-decisions-on-review-lessons)).

A decision is sent only when all of these hold:

1. The repository's `origin` matches `--repositories`, as for lessons.
2. The decision is yours: recorded under this checkout's `git config user.email`. A decision someone else made in the same clone is never sent under your name.
3. Your membership's role is `sme` or `owner`. A `member`'s decisions stay on the machine (`rigour team sync` says so under `decisions.held`).
4. The database has the review decision tables (`rigour team doctor` reports `reviewDecisions: ready`).

A correction (a lesson learned from your own edit of what an agent wrote) is not sent: its text is the code you changed.

**An approval in a pull request thread is not a team decision.** `/rigour approve` under one of Rigour's comments
([how it learns](./REVIEWER.md#how-it-learns)) is checked against GitHub: write access to the repository. That is not
the team's `sme` or `owner`, and the learning workflow that reads it signs in as a `member`. So in a repository the team
database covers, the approval is only recorded as evidence, with who gave it and the reason. The finding stays a
candidate, marked as approved in the thread in `rigour learn-reviews --list` and Studio, until an `sme` or `owner`
decides on it (`--reject <id>`); their decision is sent like any other. Each clone reads the replies from GitHub itself
(`rigour learn-reviews`). An approval recorded before the first sync is held from that sync on, and none is ever sent.

For each decision, the database receives the lesson's id, the kind of decision, when it was made, your reason (at
most 500 characters; a rewording's previous wording is left out), and:

| Field | What it holds |
| --- | --- |
| `payload.text` | The lesson's wording, only for a decision that approves it (accepted, reworded, a compiled check approved), at most 400 characters |
| `payload.scope` | For a scope decision: `file`, `folder` or `repo` |
| `payload.file`, `payload.folder` | SHA-256 hashes of the repository id and the lesson's file or folder, never the path |
| `payload.files` | Only for a reach a person named (`--to "src/orders/**/*.ts"`): which file names it is for (`**/*.ts`). Its folder is `payload.folder`, as a hash |
| `payload.habit` | Only for a [habit](./HABITS.md) a person confirmed: what it is about (`own-axios`), which file names it is for (`**/*.{ts,tsx}`, `**/outputs/*`) and whether it was counted in the code. The folder it holds in is `payload.folder`, as a hash. Its wording is in `payload.text` as the person approved it, and can name a module of yours |
| `payload.points` | For each review point the lesson was learned from: pull request number, comment id, `person` or `bot`, when it was posted, and the reviewer as a hash of the login salted per organization (see [Data and security notes](#data-and-security-notes)). Never the comment's text |

### Your team's decisions on review lessons

The same sync receives the decisions your teammates shared on this repository's review lessons, at most 500 per sync,
for listed repositories only: a repository that is not one of the team's neither sends nor receives. They are kept
on your machine under the Rigour home (`~/.rigour/team-decisions/<repository id>.json`, file mode 600), never in the
repository's `.rigour/review-lessons.json`, so teammates' names and decisions never reach git history even when a team
commits that file. A fresh clone has none until its first sync.

Every reader (the brief, review, Studio, `rigour learn-reviews --list`) sees the lessons with the team's decisions folded
in: each received decision is on its lesson's trail with the teammate's display name, and a lesson this clone never
learned is added from the wording they approved, its file (the folder of a habit, or of a reach someone named) found by hashing this checkout's tracked files. For each
question (accepted or rejected, how far it reaches, its wording) the latest person decision wins:

- a teammate's decision, and a decision of yours already sent, count from when the team database received it;
- a decision of yours this machine will still send (an `sme` or `owner` in a listed repository) holds until it comes back;
- a decision this machine never sends (a `member`'s) counts from when it was made, so a later team decision wins on
  that machine.

The brief cites a lesson a teammate settled with their display name ("approved by Jane D. (team)"). Studio's **Memory** shows each team decision on the lesson's card ("Omar K. (team) rejected it on 2026-10-09: …"), and when a later team decision settled a lesson against your own, says so ("the team decided"), with why your decision is yours only when this machine does not share it. `rigour team
doctor` says that a clone receives the team's decisions at its first sync. Evidence (a later fix, the same point raised again) never
overrides a person. Deciding on a lesson known only from the team takes it into
the repository's lessons file first (its wording, file and review points, without the team's decisions), and records
your decision there.

With pgvector, an embedding row is added for each validated or promoted lesson: the lesson id, the same ids as above, the model name, a SHA-256 hash of the embedded text and a 384-number vector. The vector is computed on your machine.

Never sent: source code, diffs, file contents, prompts, agent transcripts, the interaction log Rigour keeps of tool calls, memories saved with scope `repo` or `user`, findings and review results. A memory in which Rigour's credential scan finds a secret is refused before it is stored, so it cannot be shared.

Lessons are encrypted at rest in the local store and queue (AES-256-GCM, see [Data and security notes](#data-and-security-notes)). They are decrypted before they are sent, so the database holds them as plain JSON. Protect it accordingly.

## Set up a team, start to finish

Your team brings its own PostgreSQL; Rigour never hosts one. One administrator and each teammate follow these steps,
with no help from us; run end to end on a test database, the commands take a few minutes. Each step links to its details below.

1. **A PostgreSQL 13 or later database**, managed (any host's PostgreSQL service) or self-hosted, reachable from each
   teammate's machine over TLS. Note its administrator URL. See [What you need](#what-you-need).
2. **The schema**, as the administrator: `rigour team init-schema --database-url '<administrator URL>'`. Run it again
   after upgrading Rigour; it only adds what is missing. See [Create the schema](#1-create-the-schema).
3. **A login and a membership per person**, as the administrator, in SQL: the login, its grants, and one row in
   `rigour.memberships` with the person's role and a display name. Give `sme` or `owner` to whoever decides what the
   team's agents are told (they approve lessons and share decisions); `member` to everyone else. See
   [Create a login and a membership](#2-create-a-login-and-a-membership-for-each-person).
4. **Each teammate configures their machine** with their own URL, the three ids from their row, and the team's
   repositories: `rigour team configure --database-url '<their URL>' --organization <id> --team <id> --actor <id>
   --repositories 'github.com/<owner>/*'`. Without `--repositories`, nothing is shared. See
   [Set up each teammate](#set-up-each-teammate).
5. **Each teammate checks**: `rigour team doctor` says `connectivity: online`, the role under `permissions`
   (`["sme"]`), and `reviewDecisions: ready`. See [When something fails](#when-something-fails) for each message.
6. **Learn the repository's review lessons**, if no one has yet: in a clone, `rigour learn-reviews` reads the merged
   pull requests' review comments (the last 100; `--pr <n>` reads one) and keeps what people asked for as candidates.
   It reads GitHub, so it needs read access: `gh auth login`, or `GITHUB_TOKEN`. A candidate becomes a lesson when an
   `sme` or `owner` confirms it: `rigour learn-reviews --list`, then `--promote <id> --why "…"` (or `--reject`), or
   **Memory** in `rigour studio`. Each clone can learn the same candidates from GitHub itself, so
   `.rigour/review-lessons.json` need not be committed; committing it is harmless, since teammates' decisions are never
   written to it.
7. **Bring in the decisions people already made.** In each of the team's repositories, each `sme` or `owner` runs
   `rigour team sync --dry-run` and reads `decisions`: `yours` is how many of their own decisions on review lessons the
   first sync sends, and `yoursByKind` the same by kind (a rejection taken back shows as one `rejected` and one
   `took-back`); `notYours` lists, by git email, decisions in that clone someone else made, which are never sent
   from it (that person sends them from their own clone). Then `rigour team sync`. There is no separate import: the
   first sync is it, and each decision is sent once.
8. **See it on a teammate's machine**, after `rigour team sync` in a clone of the same repository (a `member`'s sync
   says its own decisions are `held`; that is expected): `rigour learn-reviews --list` lists the lesson, `rigour brief
   --files <its file>` cites it ("learned in PR #12, approved by Jane D. (team)"), and `rigour studio` → **How it
   learns** shows the decision on the lesson's card by display name and date. A rejection of a lesson that clone never
   learned has no wording to show, so it shows nowhere there until the clone learns that lesson itself.

**An empty brief at first is expected.** The brief serves verified lessons only (see [the brief](./BRIEF.md)), and a
lesson learned from review comments is verified only when a person confirms it (`rigour learn-reviews --promote`, or
Studio). Until someone confirms lessons, teammates' briefings carry the
repository's rules and few lessons, by design: a person decides what the team's agents are told.

## What you need

- PostgreSQL 13 or later, managed or self-hosted. The schema uses row-level security policies, `JSONB`, `INSERT ... ON CONFLICT`, triggers and the built-in `gen_random_uuid()` (13 and later). Rigour does not check the server version; on an older server `init-schema` fails at the first statement it cannot run.
- An administrator login that can create a schema (and the `vector` extension, if you want pgvector).
- One login role per person, which the administrator creates.
- For a database that is not on `localhost`, `127.0.0.1` or `::1`: TLS. Rigour refuses a remote URL without `sslmode=require` or `sslmode=verify-full`. Note that the driver reads `sslmode=require` as `verify-full`; see [TLS](#data-and-security-notes) before you pick one.
- On each machine: Node 22.13 or later and the Rigour CLI (`npm install -g @rigour-labs/cli`). The PostgreSQL driver (`pg`) is an optional dependency that npm installs by default. If it was left out, Rigour says so.
- Optional, for search by meaning: the `vector` extension with HNSW index support, and Rigour's semantic search installed on each machine (`rigour setup` asks at a terminal; `rigour setup --semantic` installs it without asking).

## Set up the database (administrator)

### 1. Create the schema

```bash
rigour team init-schema \
  --database-url 'postgresql://ADMIN:PASSWORD@db.example.com:5432/rigour?sslmode=verify-full'
```

Add `--pgvector` to also create the `vector` extension, the `rigour.lesson_embeddings` table and its indexes.

This creates the `rigour` schema with its tables, turns on row-level security on each and creates the policies:

- `meta`, `memberships` and `lessons`, for shared lessons. `rigour.meta` records `schema_version` 1. `rigour team doctor` and `rigour team configure` check that version and refuse any other. It also records `candidate_review_version` 2, for the lessons rules (see [the roles](#how-a-lesson-reaches-teammates)): per-command policies (`lessons_*_v2`), the trigger `lessons_guard`, and the column `lessons.decided_by`, added in place. `rigour team doctor` reports `candidateReview: ready`; `missing` for a database whose `init-schema` ran on an earlier version; or `older rules` when an older `init-schema` ran after this one.
- `review_decisions` and `organization_salts`, for people's decisions on review lessons (accepting, rejecting, scoping or rewording a lesson learned from code review). `rigour.meta` records `review_decisions_version` 1. `schema_version` stays 1, so earlier Rigour versions keep working against the same database. `rigour team doctor` reports `reviewDecisions: ready`; `missing` for a database created before them (running `init-schema` again adds them); or `missing grant` when the tables are there but your login cannot use them, with the `GRANT` the administrator runs (every login reads both tables; an `sme` or `owner` also inserts into `review_decisions`, as in [step 2](#2-create-a-login-and-a-membership-for-each-person)). An `sme` or `owner` sends their decisions and every member receives them (see [Your decisions on review lessons](#your-decisions-on-review-lessons)).

The schema is idempotent. Running `init-schema` again adds anything missing and recreates the policies without touching lessons. It then grants every member login listed in `rigour.memberships` what a sync needs on every team table there is (as in [step 2](#2-create-a-login-and-a-membership-for-each-person)), so a table a new version adds is usable at once, and it ends by saying what it granted and to whom. Where its login may not grant (it does not own the tables), it prints the exact `GRANT` statements for the administrator instead. One exception: with `--pgvector`, it deletes embeddings of lessons that are no longer `validated` or `promoted`. Rigour has no other migration step.

Some hosts turn on row-level security for every new table. A table with row-level security and no policy shows no rows to a non-owner login, so a correctly added member looks missing. `rigour team doctor` detects this case and tells you to run `init-schema` again, which adds the policies.

### 2. Create a login and a membership for each person

Rigour does not create login roles. Create each one with SQL, as the administrator. The grants below take effect at
once; `rigour team init-schema` also grants them, later, to every login listed in `rigour.memberships`:

```sql
CREATE ROLE rigour_jane LOGIN PASSWORD 'use-a-generated-password';
GRANT USAGE ON SCHEMA rigour TO rigour_jane;
GRANT SELECT ON rigour.meta, rigour.memberships TO rigour_jane;
GRANT SELECT, INSERT, UPDATE ON rigour.lessons TO rigour_jane;
GRANT SELECT ON rigour.organization_salts TO rigour_jane;
GRANT SELECT, INSERT ON rigour.review_decisions TO rigour_jane;
GRANT EXECUTE ON FUNCTION rigour.team_actor(text, text, text), rigour.candidate_review_state() TO rigour_jane;
-- Only with --pgvector:
GRANT SELECT, INSERT, UPDATE ON rigour.lesson_embeddings TO rigour_jane;

INSERT INTO rigour.memberships (db_role, organization_id, team_id, actor_id, role, display_name)
VALUES ('rigour_jane', 'acme', 'web', 'jane', 'sme', 'Jane D.');
```

- `db_role` is the login role's name. Rigour matches it against the connection's `current_user`.
- `organization_id`, `team_id` and `actor_id` are free-form ids you choose. The person configures the same three values on their machine, and the database checks them against this row.
- `role` is `member`, `sme` or `owner` (see the table above).
- `display_name` is optional: the name teammates see on a review decision this person shared. Use a name, not a login or an email. Without one, teammates see "a teammate".
- A login role can belong to a team once (the primary key is `db_role, team_id`).
- **An automation gets a login of its own.** Give a review bot or CI agent its own login and membership, never a person's: its own `actor_id` (for example `review-bot`) and a `display_name` that says what it is ("Review bot"). As a `member` it receives every lesson the team promoted, which is what a reviewer needs; revoking it is dropping its login. A `member` cannot share team memories: what a `member` bot saves with scope `team` arrives as its candidate, and reaches teammates' agents only once an `sme` or `owner` shares it. Give the bot `sme` only if the team accepts everything an `sme` may do: share decisions on review lessons, and publish a lesson straight to every teammate's agent with no person deciding.

Do not let member logins create objects in a schema on their `search_path`: run `REVOKE CREATE ON SCHEMA public FROM PUBLIC;` on a database created before PostgreSQL 15 (later versions do it already). Do not give anyone the schema owner's login, or a role with `BYPASSRLS`. Row-level security does not apply to a table's owner unless the table forces it, and Rigour's schema does not, so that login could read every personal lesson.

### 3. Give each person their connection URL

Each person needs a URL with their own login, for example `postgresql://rigour_jane:PASSWORD@db.example.com:5432/rigour?sslmode=verify-full`, and the three ids from their membership row. Store it where your team keeps secrets; a profile can read it from there (see below).

**Percent-encode the password.** A password with a character that means something in a URL (`@ : / ? # [ ] % &` and space) must be percent-encoded in the URL, or the URL is read wrongly: Node's URL parser, which Rigour uses, and `psql`'s libpq split an unencoded URL differently, so the same URL can work in one and fail in the other. For the password `p@ss:w#rd/1`, the URL is `postgresql://rigour_jane:p%40ss%3Aw%23rd%2F1@db.example.com:5432/rigour?sslmode=verify-full`. To encode one: `node -e 'console.log(encodeURIComponent(process.argv[1]))' 'p@ss:w#rd/1'`. Generated passwords of letters and digits need none.

## Set up each teammate

Run this once per machine:

```bash
rigour team configure \
  --database-url 'postgresql://rigour_jane:PASSWORD@db.example.com:5432/rigour?sslmode=verify-full' \
  --organization acme --team web --actor jane \
  --repositories 'github.com/acme/*'
```

| Flag | Meaning |
| --- | --- |
| `--database-url` | Required. Your own login. A remote host needs `sslmode=require` or `sslmode=verify-full`. |
| `--organization`, `--team`, `--actor` | Required. The values in your membership row. |
| `--repositories` | The team's repositories, comma-separated. Without it, nothing is sent and Rigour prints a warning. |
| `--sync-personal` | Also send personal lessons. Off by default. |
| `--pgvector` | Use the team's pgvector index. The database must already have it. |
| `--initialize-schema` | Create or update the schema first. Administrator URL only. |

`configure` connects and runs the same checks as `rigour team doctor` before it saves anything. If a check fails, it prints why and saves nothing. On success it writes `~/.rigour/team.json` with file mode 600. That file includes the database URL.

From then on, sharing is automatic. An agent's session with Rigour's briefing hook starts a sync in the background (at most one a minute for a repository), the MCP server syncs when an agent first calls one of its tools in a repository, and again after each tool call, and Studio syncs every 30 seconds while it runs. `rigour team sync` does it by hand. Each sync takes up to 200 queued items, oldest first, and sends those the rules allow. It then receives your own lessons and the team's promoted lessons that changed since its last pull (less 15 minutes, in case a teammate's clock runs behind) into the local store.

### A fresh clone or a cloud reviewer

A teammate's new clone, or an agent on a cloud machine that reviews pull requests, gets the team's promoted memories and
lessons with no setup beyond team mode: the database URL (`RIGOUR_TEAM_DATABASE_URL`) and the three ids
(`RIGOUR_ORGANIZATION_ID`, `RIGOUR_TEAM_ID`, `RIGOUR_ACTOR_ID`) from [Settings from the environment](#settings-from-the-environment)
are enough, with no `team.json` and no `.rigour` folder in the clone. On a machine that has never pulled the team's
lessons, the first `rigour_recall` waits up to 8 seconds for the first sync, so it answers with them rather than from an
empty store, and so does the first `rigour_brief`. If the sync takes longer, the recall says the team's lessons are still being fetched; if the team database
can't be reached, it says so and why, and the next tool call tries again. A machine that has pulled before answers at
once while the sync runs. A recall with no arguments lists the lessons too, after the clone's own memories: the team's
promoted lessons from all its repositories, and this repository's validated ones. Lessons a person promoted reach every
teammate whatever remote their clone uses (https or an SSH alias).

Pulling the team's promoted lessons needs no repository list. Two things do: sending this machine's own team memories
and lessons, and receiving the team's decisions on this repository's review lessons (which `rigour brief` and reviews
use). Set `RIGOUR_TEAM_REPOSITORIES` for a reviewer or an agent that saves memories (see
[How a lesson reaches teammates](#how-a-lesson-reaches-teammates)).

### Several organizations on one machine

If you work in repositories of more than one organization, use a profile instead, so each organization's team applies only in its own repositories and its database URL never lands in a file:

```bash
rigour profile add acme \
  --match 'github.com/acme/*' \
  --home ~/.local/share/rigour-acme \
  --organization acme --team web --actor jane \
  --repositories 'github.com/acme/*' \
  --database-url-command 'security find-generic-password -s rigour-acme -w'
```

`--organization`, `--team` and `--actor` go together, and need the profile's own `--home`: a team's queue, pulled lessons and `team.json` live there. The command runs at most once per Rigour process, with a 15-second limit; its output is used as the URL and never stored. A profile clears the team ids, repositories, URL, pgvector and personal-sync settings inherited from your shell. A profile does not carry `--pgvector` or `--sync-personal`: those come only from `rigour team configure` run in one of the profile's repositories, which saves the URL to the profile home's `team.json` as well. If the command fails, Rigour uses the URL in that file, if there is one. A profile without a home of its own never reads the default home's `team.json`, and `rigour team configure` refuses in its repositories. See [Several organizations on one machine](./PROFILES.md).

### Settings from the environment

Each setting can also come from an environment variable, which takes precedence over `team.json`. Team mode is on only when organization, team, actor and a URL are all set.

| Variable | Setting |
| --- | --- |
| `RIGOUR_TEAM_DATABASE_URL` | The database URL |
| `RIGOUR_TEAM_DATABASE_URL_COMMAND` | A command that prints the URL (used when `RIGOUR_TEAM_DATABASE_URL` is unset) |
| `RIGOUR_ORGANIZATION_ID`, `RIGOUR_TEAM_ID`, `RIGOUR_ACTOR_ID` | The three ids |
| `RIGOUR_TEAM_REPOSITORIES` | The team's repositories, comma-separated |
| `RIGOUR_TEAM_SYNC_PERSONAL` | `1` to send personal lessons; any other value to not send them |
| `RIGOUR_TEAM_SEMANTIC` | `pgvector` to use the pgvector index |
| `RIGOUR_LOCAL_CACHE_KEY` | A base64-encoded 32-byte key for the local encryption (see below) |

## Check that it works

### On each machine

```bash
rigour team doctor
```

It prints JSON. It exits with 1 when team mode is configured and the database cannot be used; with no team configured it reports `connectivity: local`. It checks, in order: the URL and its TLS setting, the connection, that your login has a membership row for the configured organization, team and actor, and that the schema version is 1. With pgvector it also checks the extension and table and counts indexed and missing lessons. On success, `connectivity` is `online`, `databaseRole` is your login and `permissions` holds your role. `queuedChanges` is the number of items not yet sent. `candidateReview` is `ready` when this version's lessons rules are in force (an `sme` or `owner` sees every member's team candidates; a `member` proposes their own), `missing` until an owner runs `rigour team init-schema` again, or `older rules` when an older `init-schema` put its policies back; the message says what to run.

Failures come with the fix: an untrusted certificate chain, an unreachable host, a rejected login, a missing schema, row-level security with no policy, or a login with no membership.

```bash
rigour team sync --dry-run
```

This does not connect. It reports how many queued items would be sent (`pending`), how many are held until their repository is in the team's list (`held`, with the reasons under `heldBecause`) and how many would stay on the machine (`withheld`), and, under `decisions`, how many of your decisions on this repository's review lessons the next sync sends (`yours`) and which in the clone someone else made (`notYours`). A real `rigour team sync` also reports `synced` (sent), `pulled` (received) and, under `decisions`, `sent`, `received` and any `held` reason.

### End to end, on a local database

This uses Docker and a throwaway database on your machine. A database on `127.0.0.1` needs no TLS.

```bash
docker run --name rigour-pg -e POSTGRES_PASSWORD=admin-pass -p 54329:5432 -d pgvector/pgvector:pg16

rigour team init-schema \
  --database-url 'postgresql://postgres:admin-pass@127.0.0.1:54329/postgres' --pgvector

docker exec -i rigour-pg psql -U postgres -d postgres <<'SQL'
CREATE ROLE rigour_jane LOGIN PASSWORD 'jane-pass';
GRANT USAGE ON SCHEMA rigour TO rigour_jane;
GRANT SELECT ON rigour.meta, rigour.memberships TO rigour_jane;
GRANT SELECT, INSERT, UPDATE ON rigour.lessons, rigour.lesson_embeddings TO rigour_jane;
GRANT SELECT ON rigour.organization_salts TO rigour_jane;
GRANT SELECT, INSERT ON rigour.review_decisions TO rigour_jane;
GRANT EXECUTE ON FUNCTION rigour.team_actor(text, text, text), rigour.candidate_review_state() TO rigour_jane;
INSERT INTO rigour.memberships (db_role, organization_id, team_id, actor_id, role, display_name)
VALUES ('rigour_jane', 'acme', 'web', 'jane', 'sme', 'Jane D.');
SQL

rigour team configure \
  --database-url 'postgresql://rigour_jane:jane-pass@127.0.0.1:54329/postgres' \
  --organization acme --team web --actor jane \
  --repositories 'github.com/acme/*' --pgvector

rigour team doctor
rigour team sync --dry-run
rigour team sync
```

`configure` here overwrites `~/.rigour/team.json`. Use a scratch `RIGOUR_HOME` or a profile if you already have a team configured.

### Between two people

1. Provision two logins in the same organization and team: Jane as `sme`, Sam as `member`. Both configure their machines with the same `--repositories`.
2. In a repository whose `origin` matches the list, Jane's agent saves a memory with scope `team`. Jane runs `rigour team sync`: `synced` is at least 1.
3. Sam runs `rigour team sync`. The candidate does not arrive: `pulled` does not count it.
4. Jane opens `rigour studio`, **Memory**, and clicks **Share with team** on the memory, then runs `rigour team sync`.
5. Sam runs `rigour team sync` again. `pulled` now includes the team copy, and Sam's agent receives it from `rigour_recall` and `rigour_context_scope`.
6. Stop the database and use an agent as usual. Checks and learning continue locally; Studio's Storage indicator shows `offline` and the number queued. Start the database again and run `rigour team sync`: the queued items are sent.

## When something fails

Rigour shares nothing it cannot account for, and never blocks your work on the database.

- **Nothing configured, or no repositories listed.** Nothing is sent.
- **A lesson from a repository not in the team's list.** Held in the queue (`held` in `rigour team sync`) and sent with the first sync after the repository is added.
- **A repository without `origin`, a personal lesson without `--sync-personal`.** Kept on the machine and marked `not sent: <reason>`. Not retried.
- **A remote URL without TLS.** Refused before any connection.
- **Membership missing.** `configure` saves nothing; `sync` stops before sending anything.
- **The database refuses one lesson** (row-level security, a constraint, the lesson guard). That item is set aside, marked `refused by the team database: <reason>`, this machine takes the team database's version of the lesson (a shared copy it never took is removed here), and the rest of the queue is sent.
- **The team database has a newer version of a lesson** (a teammate changed it later, by their clock). The change is not applied: it is set aside as `not sent: the team database has a newer version of this lesson; this machine now has it`, and this machine takes the team's version. A change made here is always stamped after the version this machine had, so a clock that runs behind never loses one.
- **Your login lacks a grant.** The sync stops with one line naming the table and the `GRANT` the administrator runs (for example `your login lacks SELECT on rigour.organization_salts; ask the administrator to run: GRANT SELECT ON rigour.organization_salts TO "rigour_jane";`). Nothing is set aside: once granted, the next sync sends it all. `rigour team doctor` reports the same before the first sync (`reviewDecisions: missing grant`).
- **Database unreachable or a send fails.** The item stays queued, its attempt count and error are recorded, and the sync stops. The next sync retries from the oldest item. The MCP server and Studio ignore sync errors, so checks, hooks, reviews and local learning carry on. Studio shows `offline` with the number queued.
- **Review decisions not sent**, with the reason under `decisions.held` in `rigour team sync`:
  - `repository is not one of the team's repositories` or `repository has no origin remote`: the repository neither sends nor receives. Add it to `--repositories` if it should.
  - `a member's decisions stay on this machine: an sme or owner shares them`: by design; an `sme` or `owner` can make the same decision in their clone.
  - `no git user.email here, …`: set `git config user.email` in the checkout. Without it, Rigour refuses new decisions too, so none is recorded as nobody.
  - `the team database has no review decisions yet: run rigour team init-schema`: the administrator runs it again.
  - `decisions.waiting` is above 0: your "not a rule" or "take back" decisions wait for a database that takes them; the administrator runs `rigour team init-schema` again, and the next sync sends them.
  - `no membership for this login in this organization and team`: the ids in `rigour team configure` and the membership row differ.
- **A teammate's lesson shows no file.** Its file hash matched no file tracked in this checkout (a rename, or not checked out). The lesson is still served by its words.
- **Embedding model unavailable.** The lesson is sent without an embedding. Search by meaning returns `degraded` and an empty list; everything else works.

## Search by meaning with pgvector

The `lessons` table is the record. pgvector only ranks: it cannot change a lesson's state, publish it or make it a rule.

With `--pgvector`, each validated or promoted lesson you send is embedded on your machine (a 384-dimension `Xenova/all-MiniLM-L6-v2` vector over the lesson's kind, subject and source) and stored with the model's name. The index is HNSW with cosine distance. `rigour_recall` with a query and `rigour_context_scope` then include the closest team lessons above a similarity floor, each with its repository id, state, confidence and source.

```bash
rigour team semantic-backfill            # embed your validated lessons that have no vector yet (default 200 per run)
rigour team semantic-search 'safe database migration'   # what agents would be offered, as JSON
```

`semantic-backfill` embeds only lessons whose actor is you. `semantic-search` returns at most 25 candidates and an empty list until someone has sent a validated or promoted lesson. Do not insert made-up lessons to fill it.

## Bring in lessons from before team mode

Decisions on review lessons need no import: the first sync sends the ones already in the repository's lessons file (see [Set up a team, start to finish](#set-up-a-team-start-to-finish), step 7).

Lessons learned before you configured team mode are not queued. To queue a repository's personal lessons:

```bash
rigour team import-local ~/src/api ~/src/web --dry-run
rigour team import-local ~/src/api ~/src/web
rigour team sync
```

With no paths, it uses the current repository. It queues only personal lessons, assigns lessons with no owner to your actor, skips lessons owned by another actor, and never makes anything a team lesson. Running it again does not queue the same version twice. The queued lessons are personal, so they are sent only with `--sync-personal`.

## Stop sharing

- **One person stops.** Delete `~/.rigour/team.json` (or `.rigour/team.json` under the profile's home) and unset the `RIGOUR_TEAM_*`, `RIGOUR_ORGANIZATION_ID` and `RIGOUR_ACTOR_ID` variables. For a profile, run `rigour profile add` again with the same name and without the team flags; that replaces it. With no team configuration, nothing new is queued and sync does nothing. Lessons already received stay in the local store.
- **Share fewer repositories.** Run `rigour team configure` again with a shorter `--repositories`. Items already queued for the removed repositories are held back at the next sync.
- **Remove a person.** As the administrator, delete their row from `rigour.memberships`, or drop their login. Their next sync fails the membership check and sends nothing. Lessons they already sent stay in the database until you delete them.
- **Remove team lessons.** There is no Rigour command for it. Delete rows from `rigour.lessons` with SQL; their embeddings are deleted with them. Copies already received stay in teammates' local stores.

## Data and security notes

- **Visibility is enforced by the database.** Row-level security lets a login read its own membership row, its own lessons, and the team's promoted lessons in its own organization and team; an `sme` or `owner` also reads every team lesson of their team, in any state. A login inserts and updates its own personal lessons and its own team candidates (`candidate` or `superseded`, old row and new; a candidate may also become `rejected`), and other team lessons only with role `sme` or `owner` (see what an `sme` or `owner` may and may not do, above). It deletes only its own personal lessons. Nobody reads or writes another person's personal lesson. The organization and team of a sent lesson come from the membership row, and its actor too, except a member's team lesson an `sme` or `owner` shares or drops, which keeps its author. The trigger `lessons_guard` keeps each lesson's identity and text as written and stamps `decided_by`.
- **Review decisions are append-only.** A login can read its own team's decisions, and insert one only as `sme` or `owner` under its own actor. There is no update or delete policy, so even a login granted `UPDATE` or `DELETE` changes no row; a decision taken back is a new row. The server sets when a decision arrived and the decider's display name from the membership row; the client sets neither.
- **Reviewer hashes.** A review decision names who raised the review point only as a hash of the login, salted with a random value per organization (`rigour.organization_salts`, created for each organization when its first membership is added). A hash from one organization never matches another's. Inside a small team, someone who can read the decisions can still guess which login a hash is by hashing each teammate's login with the salt. The hashes live only in your own database, behind row-level security.
- **TLS.** Prefer `sslmode=verify-full`. The PostgreSQL driver Rigour uses (node-postgres) does not give `sslmode=require` libpq's meaning: it treats `require` (and `prefer`, `verify-ca`) as `verify-full` and prints a `SECURITY WARNING` saying so. A URL that works in `psql` with `sslmode=require` can therefore fail in Rigour with a certificate error on a machine that does not have the provider's root CA. Your choices, strongest first:
  - **`sslmode=verify-full` with the provider's CA** (below): encrypted and verified.
  - **`?uselibpqcompat=true&sslmode=require`**: libpq's meaning, encrypted but not verified, so it connects without the CA and is open to a man in the middle on the network path. Add `sslrootcert=/path/to/provider-ca.crt` and it verifies the certificate against that CA (libpq's `verify-ca`), without checking the host name.

  If your host signs its certificate with its own root CA, keep verification on and point Node at the CA: `export NODE_EXTRA_CA_CERTS=/path/to/provider-ca.crt`, then run `rigour team doctor`. Two workarounds until Rigour can scope these per profile:
  - **The CA for every Rigour run.** Node reads `NODE_EXTRA_CA_CERTS` only when it starts, and the MCP server and hooks start from your agent, not your shell. Set it where your agent's process inherits it (your login shell's profile, or your OS's per-user environment), then restart the agent. It adds that CA for every Node program you run, not only Rigour.
  - **A certificate for a name you do not connect to.** Some providers' certificates name a DNS name that does not resolve from your network (an internal name, or a name for a different endpoint than the one you connect to). With `verify-full` the host in the URL must match the certificate. Map the certificate's name to the server's address in your hosts file (`/etc/hosts`, or `C:\Windows\System32\drivers\etc\hosts`), for example `203.0.113.10  db-internal.provider.example`, and use that name in the URL. Keep `verify-full`; do not turn verification off.
- **The URL holds a password.** `rigour team configure` saves it in `team.json` with file mode 600. A profile's `--database-url-command` keeps it in your keychain or vault instead.
- **Local encryption.** Lesson evidence and queued items are encrypted on disk with AES-256-GCM. The key is `RIGOUR_LOCAL_CACHE_KEY` if set (base64, 32 bytes), otherwise a key Rigour creates once in `~/.rigour/team-cache.key` with file mode 600.
- **Load on the database.** A sync reads only lessons changed since that machine's last pull, through the index `rigour.lessons (organization_id, team_id, updated_at)`. The first sync on a machine reads everything it may see. The MCP server syncs after each tool call and Studio every 30 seconds. A database created by an earlier version gets the index when the administrator runs `rigour team init-schema` again.
- **Agents in the cloud: pin a current MCP server.** `rigour_recall` takes a `query` (search by meaning) from `@rigour-labs/mcp` 6.5.3 on. Earlier servers accept only an exact `key` and ignore `query`, without an error: a search returns every memory unranked, or `NO MEMORY FOUND` when the agent puts its words in `key`. A cloud agent or CI runner that installs the MCP server itself often has an old version cached or pinned. Pin it to a current version (`npx -y @rigour-labs/mcp@<version>`, the same version as your CLI) rather than an unpinned or long-cached install.
- **Network.** The only connection is to the database URL you configure. See [Security, privacy and network use](./SECURITY.md) for every connection Rigour makes.
