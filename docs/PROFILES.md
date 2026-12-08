# Profiles: one machine, many organizations

If you work for more than one company, or keep side projects next to your job, each needs its own Rigour memory, lessons, settings (including model keys) and team database. A profile ties those to the repositories they belong to, so the right ones apply wherever you run Rigour: the CLI, the agent hooks and the MCP server.

## Set one up

```bash
rigour profile add acme \
  --match 'github.com/acme/*,~/work/acme' \
  --home ~/.local/share/rigour-acme \
  --organization acme --team web --actor dev-jane \
  --repositories 'github.com/acme/*' \
  --database-url-command 'security find-generic-password -s rigour-acme -w' \
  --github-account jane-acme

rigour profile which    # in a repository: the profile and home that apply
rigour profile list
```

- `--match`: path prefixes or origin remotes (`github.com/acme/*` for every repository under an owner, or an exact `github.com/acme/api`). The most specific match wins, whatever the order of the list: an exact remote or the repository's own folder over `owner/*` or a folder above it; on a tie between patterns of the same kind, the earlier profile. A git worktree is matched by its own folder and by its main checkout's. When different profiles claim a checkout equally through different things (its folder, its main checkout's folder, its remote), none applies: Rigour says so, commands other than the hooks and `rigour profile` refuse to run there, and the hooks keep nothing there; set `RIGOUR_PROFILE` to the profile it belongs to, move it, or make one match more specific. `rigour profile which` names the pattern that won. An origin on an SSH host alias (`git@work-github:acme/api`) is compared as the host the alias names in your ssh config. Adding a profile under a name that exists replaces it where it is, and says `replaced`.
- `--home`: where this profile's `.rigour/` lives: memory, lessons, settings and keys, telemetry, review state. A path ending in `.rigour` is that folder itself, so the state is always in one directory; `profile add` prints which. A home from before 6.11.1 that already holds state one level deeper (`<home>/.rigour`) keeps using it. If `rigour doctor` says state is in both, `rigour doctor --merge-state` lists how the left-over files would join the live ones (a dry run) and `--yes` does it: nothing is deleted or overwritten, and a file both hold keeps the live one, the other renamed `<name>.merged-<date>`.
- Team settings come from the profile only. Any `RIGOUR_TEAM_*` or `RIGOUR_ORGANIZATION_ID` inherited from your shell is cleared, so another organization's team can never apply. `--database-url-command` prints the database URL when Rigour needs it (from a keychain or a vault); the URL is never written to the file.
- `--github-account`: the account whose token fetches a pull request's previous review for the reviewer (`gh auth token --user`).
- `--codex-home`: this profile's own Codex home. The codex judge runs with it as `CODEX_HOME`, so it reads this profile's login, `config.toml` and `AGENTS.md`, never another organization's. Sign in there once: `CODEX_HOME=<dir> codex login`. Without it, a profile does not run the codex judge while the shared Codex home (`CODEX_HOME`, else `~/.codex`) holds `config.toml`, `AGENTS.md` or memories: the review says so, with this fix.
- `--cursor-shared`: let the cursor judge run under this profile. cursor-agent always reads your own Cursor rules, MCP servers and settings, and has no switch to give a profile its own, so under a profile it is skipped unless you allow it here.

Profiles live in `~/.rigour/profiles.json` in your real home (or `RIGOUR_PROFILES`). Repositories that match no profile use the default home, as before. A `RIGOUR_HOME` you set yourself turns profiles off for that run: no profile replaces the home you chose or brings its team, so a run you isolate stays isolated.

A profile without `--home` shares the default home: its memory, lessons and keys sit with those of every repository that matches no profile and of every other profile without a home. Give each organization its own `--home` to keep them apart. Its team is still its own: it never takes the team saved in the default home's `team.json`, and `rigour team configure` refuses there (give the profile a home, or its team flags).

What a profile sets for a run (`RIGOUR_HOME`, the team variables, `RIGOUR_GITHUB_ACCOUNT`) is recorded with it, and taken back when Rigour next applies a profile, so a Rigour process started from another one (an agent's tool call, a reviewer's judge) runs with the profile of its own repository, or with none. A value you set in your shell, which no profile set, stays: `RIGOUR_GITHUB_ACCOUNT` where the profile names no account, and `RIGOUR_REVIEW_LESSONS`, which no profile sets and which points every repository at that one lessons file. The record of what was set (`RIGOUR_PROFILE_SET`) is trusted as given: a process that sets it by hand can make Rigour take back a variable you set yourself.

## What it guarantees

- **The CLI and the hooks** apply the profile of the repository they act on before anything else loads. For an agent's hook, that is the repository its payload names (with `--if-enabled`, the agent's project directory), wherever the hook process started; a git worktree is its repository's, wherever the worktree is. A hook asked about a repository of another profile than the one it applied never answers from the wrong one:
  - the briefing hooks give one line saying so in place of a briefing, and the stop review is skipped with it;
  - the edit check (`hooks check`) runs on a file in such a repository only the checks that need nothing but the file (protected paths, credentials and the other security patterns), with the verdict they give under its own profile, says so in one line, and records nothing about it: no findings, lessons, team sync or session baseline. A shell call into such a repository gets those checks on its changed files (at most 200, each under 1 MB; the line says how many);
  - the agent push gate runs again in that repository, as its own process under its own profile, and that run's answer is the answer. It is stopped, with everything it started, after `RIGOUR_PUSH_GATE_TIMEOUT_MS` (110 seconds unless set, under Claude Code's own hook timeout) or when the hook is stopped, and the push is refused saying so; git's pre-push gate refuses.
- **`rigour check` and `rigour scan`** refuse, one line each, a path named to them in a repository of another profile, and keep nothing about it; they fail only when no path was left to check.
- **The MCP server** applies the profile of the repository it serves (`RIGOUR_CWD`, else where it started), and refuses a tool call for a repository of another profile, or one naming files (`files`, `file`) in one. A single server registered globally answers only for its own profile, never with the wrong memory or team.
- **Team sync** sends only lessons from the team's own repositories (`--repositories`); everything else stays on the machine. See [Team database](./TEAM_DATABASE.md).
- `RIGOUR_USER_MEMORY=off` keeps a server out of the memories you keep for all your repositories.
- **The reviewer's judges** read nothing another organization keeps on this machine: claude runs isolated, codex runs only in the profile's own Codex home (or when the shared one holds nothing of anyone's), cursor only when the profile allows it. A judge skipped this way is never a pass. `rigour doctor` lists which judges run isolated and which are skipped and why. See [what each judge can see](./REVIEWER.md#what-each-judge-can-see).
- **`rigour doctor`'s push-gate self-test** pushes from a scratch clone in the temp folder, under the home of the repository you ran it in. A profile whose match covers the temp folder never applies to it, so another organization's home or team is never used.

## What isolation is tested

End-to-end tests (`packages/rigour-cli/src/profile-isolation*.test.ts`) run the built `rigour` and `rigour-mcp` in their own processes, in real git repositories, with a throwaway home and a home per profile; nothing in Rigour's storage is replaced. Two organizations' profiles, plus a repository that matches none. They show:

- Each repository applies its own profile's home; one that matches none, the default home.
- Memory saved through `rigour_remember` (user and repository scope) and a validated lesson in the local store, in one profile's repository: returned by that repository's MCP recall; absent from the other profile's and the unprofiled repository's MCP recall (all memories, and by key), `rigour brief`, and Studio's learning and governance data and lesson list (their loaders, as the Studio server calls them). No file outside that profile's home and that repository's checkout holds them.
- The telemetry choice and counters stay in the profile's home.
- An MCP server refuses calls for a repository of another profile, or of none, in every direction.
- A repository moved to another profile loses the old profile's memory and lessons, keeps its checkout's own `.rigour/memory.json`, and a server of the old profile refuses it.
- Two checkouts of one remote in two profiles: one profile's team decisions (the decision cache a team sync writes) and local lessons reach its checkout's `rigour brief`, prompt hook, edit hook, `rigour review-task` (the reviewer's lessons) and Studio, and none of the other checkout's. Also when the hook process starts in one checkout and its payload names the other, for the prompt hook, the edit hook and the DLP pre-tool hook with `--brief`; with `--if-enabled` and the other profile's project, the edit hook says why it does not brief.
- The edit check, for a file in another profile's repository, records nothing about it in the applied profile's home, says it was only checked statelessly, and gives a credential the same verdict as under its own profile (a token beside `process.env` or under an "example" comment, a database URL with a password, a clean file); a shell call into such a repository has its changed files checked the same way. `rigour check` and `rigour scan`, and the MCP `rigour_check`, `rigour_hooks_check` and `rigour_review`, refuse a path in another profile's repository and keep nothing about it. A checkout two profiles claim equally (a worktree in one profile's folder of another profile's repository, in either list order) gets neither: `profile which` says why, `rigour check` refuses, the edit check keeps nothing in any home and still blocks a credential, and `RIGOUR_PROFILE` chooses; a session whose directory is another profile's repository is recorded in that profile's home, wherever the hook started. A push from one profile's session to another's repository (named in the agent's shell, absolute or relative to where that shell was) is gated there, its state kept in that repository's profile's home; a gate run past its time limit is stopped and the push refused. A git worktree made outside the folder a profile names applies that profile.
- Team settings: each profile resolves only its own organization, team, actor and database URL, with another organization's in the shell and in the default home's `team.json`; its URL command runs only in its own repositories (directly and in `rigour team sync`); a failing command falls back to its own home's `team.json` only. An unprofiled repository uses the shell's team settings. A profile without a home never takes the default home's team, and `team configure` refuses there.
- Environment: a `RIGOUR_HOME` you set turns profiles off; what a profile set, inherited by a child Rigour process, is taken back in a repository of another profile or of none; your own `RIGOUR_GITHUB_ACCOUNT` and `RIGOUR_REVIEW_LESSONS` stay.
- Against a real PostgreSQL (`profile-isolation.pg.test.ts`, run when `RIGOUR_TEST_DATABASE_URL` is set; not in CI): two organizations' team databases. What an agent shares goes to its own organization's database only; what one team published reaches its own repository's recall after a sync, and never the other profile's or the unprofiled repository's recall, home or database.

Not covered by these tests:

- Studio's HTTP server and its `/api/memory` page (the server starts a browser and embedding work); its loaders are called directly instead.
- The MCP `rigour_brief` tool, MCP recall by `query` (meaning search), and a full `rigour review` with judges.
- The push gate stopping when the hook itself is stopped (only its time limit is tested), and the progress lines left out of a refusal it relays.
- The stop hook's refusal, end to end; git's pre-push gate refusing is covered by a unit test only (git runs it in the repository being pushed, whose profile the CLI applies).
- A git worktree whose main checkout is a bare repository (only the main checkout's folder is matched, not a bare one).
- Telemetry sent over the network (never enabled in the tests).
- Git worktrees of one repository placed under different profiles: Studio reads every worktree's `.rigour` as one repository's.
