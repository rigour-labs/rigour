# Behind a model gateway, with no direct egress

This page is for a team whose machines reach models only through their own gateway (a router in front of
several model vendors, or an approved Claude Code or Codex setup) and reach nothing else outside. It lists every
network call Rigour makes, how to point each one at an address you run, and the switch that makes Rigour contact
nothing else. [Security, privacy and network use](./SECURITY.md) has the full table of what each call sends and
what Rigour stores.

The hosts below are examples: `llm-gateway.internal` for your model gateway, `hf-mirror.internal` for a Hugging
Face mirror, `npm.internal` for an npm registry mirror.

## In short

```bash
export RIGOUR_OFFLINE=1                                  # Rigour contacts only what you configured
export HF_ENDPOINT=https://hf-mirror.internal            # only if you use local models or semantic search
export ANTHROPIC_BASE_URL=https://llm-gateway.internal   # the claude reviewer, through your gateway
export ANTHROPIC_AUTH_TOKEN=...                          # the gateway's key, if it needs one
rigour doctor                                            # the Network section lists every address
```

## The offline switch

`RIGOUR_OFFLINE=1` (also `true`, `yes` or `on`) means Rigour itself contacts only addresses your team configured:

- the API judge's `review.reviewer.api.url`;
- `--api-base-url` (or `deep.apiBaseUrl` in Rigour's settings) for `--deep`;
- the team PostgreSQL database;
- an explicit `gates.deprecated_dependencies.registry`;
- `HF_ENDPOINT`;
- a GitHub Enterprise host, judged per call by the host that call reaches: `gh` reaches `GH_HOST`; `learn-reviews`
  and `review-post` reach `GITHUB_API_URL`, else `api.github.com`; `git fetch` and `push` reach `origin`. One of
  these never stands in for another, and public `github.com` is never a configured address.

**gh's host under offline.** With `GH_HOST` set, every gh call goes there. Without it, when every remote of the
repository reaches one GitHub Enterprise host, Rigour sets `GH_HOST` to that host for the gh calls it starts, `gh api`
included (which the reviewer, outcomes and `backtest init` read with), so they reach your server and the review keeps
its pull request context; nothing else needs setting. Anything in doubt is refused: remotes on different hosts (gh may
prefer `upstream` to `origin`), a remote on public github.com or another public forge (gitlab.com, bitbucket.org,
dev.azure.com, codeberg.org: never taken for a GitHub server), no remote, or an SSH remote ssh cannot resolve (it is
read as ssh reads it, an alias's `HostName` from `ssh -G`; with no ssh or an unreadable config the host is unknown).
Rigour does not read gh's own per-repository choice (`gh repo set-default`). With offline off, gh is started as before.

An address that comes from `rigour.yml` (the `registry`, the API judge's `url` and its `key_env`) is the checkout's,
and a branch can change it. So under offline, a review uses it only when `rigour.yml` at the review's base (the
merge-base with `--base`, or `HEAD` for uncommitted changes) has the same value; otherwise it is refused with that
reason. When a base was asked for (`--base`, `--since`, or the reviewer's base) and cannot be found (a shallow clone,
a missing ref, unrelated history), the address is refused too. A review that already reads its config at a trusted
ref (`--independent`) uses it as read.

In CI, a run that was given no base (`rigour check`, the MCP `rigour_check` tool, the agent hooks) finds its own: a
pull request's target branch, from the CI's variable (`GITHUB_BASE_REF`, GitLab's, Bitbucket's, Azure's, Jenkins's,
Buildkite's), else the repository's default branch (origin's `HEAD`, GitHub's event, or `CI_DEFAULT_BRANCH`), and
compares with `rigour.yml` at the merge-base. A pull request that changes the `registry` is refused. A push to the
default branch, and a `pull_request_target` run that checks out the base branch's commit (its default), are their own
base, so the team's `registry` is used.

**Offline CI that sets `gates.deprecated_dependencies.registry` needs the base's commits:** check out with full
history (`actions/checkout` with `fetch-depth: 0`), or `git fetch origin <branch>` before Rigour. With a shallow
checkout the registry lookup is skipped, and the reason names what is missing (the pull request's target branch, the
default branch, or which branch is the default) and how to fetch it.

Only a local run outside CI that asks for no base uses the checkout's `rigour.yml` as it is. `rigour doctor` says,
for every address, where it came from.

With it on:

- The update check and telemetry are off, whatever was chosen.
- Nothing is downloaded from a default host. A cached local model is used as it is; the model version check is
  skipped (the last version seen, else the version this release bundles); with no cached model, `--deep` without a
  key stops with the reason.
- Any call that would need an address nobody configured is refused with one line that names the address and what
  allows it, for example `RIGOUR_OFFLINE=1: not contacting api.github.com; set GITHUB_API_URL to your GitHub
  Enterprise API`.
  Nothing is skipped silently and nothing waits on a connection that cannot succeed.

| Call | Under `RIGOUR_OFFLINE=1` |
| --- | --- |
| Update check (`registry.npmjs.org`) | Off |
| Telemetry (`api.mixpanel.com`) | Off |
| Local model files and version check (`huggingface.co`) | Refused unless `HF_ENDPOINT` is set; a cached model is still used |
| llama.cpp engine download (`github.com`) | Refused; install `llama-cli` on `PATH`, or copy `~/.rigour/bin` from a connected machine |
| Embedding model for semantic search (`huggingface.co`) | Loaded only from the library's cache unless `HF_ENDPOINT` is set; without it, recall and pattern matching use keywords, and the warning says why |
| Deprecated-dependencies registry (`registry.npmjs.org`) | Asked only when `gates.deprecated_dependencies.registry` is set, and, in a review or in CI, when the base's `rigour.yml` names the same one (see above); otherwise only the day's cache answers, and the check says so |
| `--deep` with a cloud provider | Refused unless `--api-base-url` (or `deep.apiBaseUrl`) is given; `--provider ollama` and `lmstudio` on this machine still work |
| API judge | Runs: its `url` is configured |
| `rigour learn-reviews`, `rigour review-post` (`api.github.com`) | Refused unless `GITHUB_API_URL` names a GitHub Enterprise API (`GH_HOST` does not count: these calls do not use it) |
| `rigour setup --github --open-pr` (`git fetch`, `git push`, `gh pr create`) | Refused before anything starts unless `origin` and `gh`'s host are GitHub Enterprise |
| `gh`, which Rigour runs for the pull request, its reviews, CI results, the goal check, `rigour brief`'s goal, names a change shares with your other repositories and `rigour backtest init` | Runs when the host gh reaches is GitHub Enterprise: `GH_HOST`, or, without it, the one host every remote reaches, which Rigour passes to gh as `GH_HOST` (see above); `GITHUB_API_URL` does not count. Otherwise not started: the review goes on without pull request context and says so in its caveats; `rigour brief` goes on without the pull request's goal and says so; outcomes and `backtest init` stop with the reason; the goal check has no description to check against. `gh auth` and `gh config` (no network) still run |
| Team database | Runs: it is configured |
| A reviewer CLI | See below |
| `rigour setup`'s npm install, `npx` in agent hooks and the MCP entry, `rigour demo --repo`'s `git clone` | Not refused: npm and git use their own settings (an internal registry, the URL you gave). `rigour doctor` lists them |

### What Rigour cannot police

The reviewer runs the agent CLIs installed on the machine (`claude`, `codex`, `cursor-agent`), and each one makes
its own calls. Rigour cannot see or block those. So under `RIGOUR_OFFLINE=1` it decides from each CLI's own settings
where its model calls go, and refuses one that would call its vendor's public API, with the reason and the fix:

| CLI | Runs under offline when | Refused otherwise, with |
| --- | --- | --- |
| `claude` | `ANTHROPIC_BASE_URL` is set, or `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX` or `CLAUDE_CODE_USE_FOUNDRY` is on (`1`, `true`, `yes` or `on`, as Claude Code reads it) | `claude: RIGOUR_OFFLINE=1: not contacting api.anthropic.com; set ANTHROPIC_BASE_URL to your gateway, or ...` |
| `codex` | The provider Codex uses (`model_provider`, or the selected `profile`'s) is a custom provider with a `base_url`, the built-in `openai` with `OPENAI_BASE_URL`, `amazon-bedrock`, or a local server (`ollama`, `lmstudio`, `oss`) | `... choose a custom model provider whose base_url is your gateway ...` |
| `cursor-agent` | Never: it has no gateway setting | `... leave cursor out of review.reviewer.reviewers` |

A base URL on a vendor's own domain (`anthropic.com`, `claude.ai`, `openai.com`, `chatgpt.com`, `cursor.com`) is the
vendor, whichever variable names it: `ANTHROPIC_BASE_URL=https://api.anthropic.com` is refused like no setting at all.
Codex is read as Codex 0.173 resolves it: a `[model_providers.openai]` table cannot override the built-in `openai`
provider (Codex itself says so), so it does not make codex a gateway. Codex's top-level `openai_base_url` setting is
not read; a codex that relies on it is refused under offline.

A refused judge is listed under `skipped` in the review's mode; when no judge is left, the review is unavailable,
never a pass, and its reason is that line. A CLI that runs still makes whatever other calls it makes (its login, its own update
check, its telemetry): set those through the CLI's own settings.

## Pointing each review path at your gateway

### Claude Code

Claude Code reads its endpoint from the environment, and the reviewer passes your environment to it:

```bash
export ANTHROPIC_BASE_URL=https://llm-gateway.internal
export ANTHROPIC_AUTH_TOKEN=<gateway key>      # sent as a bearer token; or ANTHROPIC_API_KEY for an x-api-key gateway
```

Or through your cloud account: `CLAUDE_CODE_USE_BEDROCK=1` (with `AWS_REGION` and AWS credentials; an endpoint in
`ANTHROPIC_BEDROCK_BASE_URL`), `CLAUDE_CODE_USE_VERTEX=1` (with `CLOUD_ML_REGION` and `ANTHROPIC_VERTEX_PROJECT_ID`;
`ANTHROPIC_VERTEX_BASE_URL`), or `CLAUDE_CODE_USE_FOUNDRY=1` (`ANTHROPIC_FOUNDRY_RESOURCE` or
`ANTHROPIC_FOUNDRY_BASE_URL`). These names are the ones Claude Code 2.1.332 reads. `ANTHROPIC_API_KEY` overrides
the CLI's own login; when it is stale the review says so (see [The reviewer](./REVIEWER.md)).

### Codex

Give Codex a custom provider in `~/.codex/config.toml` (or the `CODEX_HOME` a [profile](./PROFILES.md) gives it):

```toml
model = "gpt-5"
model_provider = "gateway"

[model_providers.gateway]
name = "Company gateway"
base_url = "https://llm-gateway.internal/v1"
env_key = "GATEWAY_KEY"     # the variable that holds the gateway's key
wire_api = "responses"
```

The key goes in `GATEWAY_KEY`, never in the file: a provider table that carries a credential (a header, a bearer
token, a key in its `base_url`) is refused for `run_code`, which passes the provider to Codex on its command line.

### The API judge

Any OpenAI-compatible chat-completions endpoint with tools, named `api` in `reviewers`:

```yaml
review:
  reviewer:
    enabled: true
    reviewers: [api]
    api:
      url: https://llm-gateway.internal/v1   # /chat/completions is appended
      model: <a model your gateway serves>
      key_env: GATEWAY_KEY                   # read from this variable, never from this file
```

It reads no local configuration and runs no CLI, so it is the path that depends least on each machine.

### `--deep`

```bash
rigour check --deep -k "$GATEWAY_KEY" --provider custom --api-base-url https://llm-gateway.internal/v1 --model-name <model>
```

Use `--provider claude` for a gateway that speaks Anthropic's API. `rigour settings set deep.apiBaseUrl <url>` makes
the URL the default. See [Model review](./MODEL_REVIEW.md).

### `run_code` and API keys

A judge that runs code (`review.reviewer.run_code: on`) keeps its own login: `CLAUDE_CODE_OAUTH_TOKEN`,
`ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` for claude; `CODEX_HOME`, `OPENAI_API_KEY`, `CODEX_API_KEY` and its
provider's `env_key` for codex. Everything else that looks like a secret is removed, including the other judge's
login, `AWS_*` and `GH_*`. A provider `env_key` that names Rigour's own key (`RIGOUR_API_KEY`), a cloud or GitHub
credential (`AWS_*`, `GH_*`, `GITHUB_TOKEN`, `DATABASE_URL` and the like) or the other judge's login is not kept: that
codex judge stays read-only, and the review says why.

What this means: the judge that runs code holds the key. The code it runs has no network, so the judge's answer is
the only way the key could leave. Rigour redacts the kept values from that answer as they are and in hex, base64 and
base64url, wherever they appear, also wrapped across lines (`openssl base64`, Python's `encodebytes`), grouped with
spaces, or split across an `xxd` dump's lines. A judge told to disguise a key any other way (another encoding, a
reversed or interleaved string, a few characters at a time) could get past that. Running code
on a pull request someone else wrote is a trust decision: turn `run_code` on only where you would trust that code
with the key.

**Not supported:** Bedrock with `run_code`. `AWS_*` is removed from a judge that runs code, so a claude judge on
Bedrock has no credentials there. Leave `run_code` off for it, or use a gateway with `ANTHROPIC_BASE_URL`.

## Hugging Face mirror

`HF_ENDPOINT` (the variable Hugging Face's own tools read) moves every Hugging Face download: the local model files,
the model version check and the embedding model for semantic search. A trailing slash is fine. Downloads are https
only: a value that is not an https URL (http included) is warned about once and Hugging Face is used, and under
`RIGOUR_OFFLINE=1` it counts as not set, so the download is refused with that reason. Only the mirror's origin and
path are used: a user, a password, a query or a fragment in the value is dropped (and said), so the mirror cannot need
credentials in its URL, and no URL Rigour prints or stores carries one.

```bash
export HF_ENDPOINT=https://hf-mirror.internal
```

The mirror needs the same paths as Hugging Face: `rigour-labs/rigour-<tier>-v<version>-gguf`, the stock
`Qwen/Qwen2.5-Coder-*-Instruct-GGUF` models, `datasets/rigour-labs/rigour-rlaif-data` and
`Xenova/all-MiniLM-L6-v2`. Or skip the mirror: run `rigour deep pull` on a connected machine and copy
`~/.rigour/models` and `~/.rigour/bin`, or pass `--model-path <file.gguf>`.

## Proxies

Node's `fetch` and `https.get` ignore `HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY` by default. When one of those is
set, the `rigour` CLI and the MCP server turn them on for Rigour's own calls with Node's
`http.setGlobalProxyFromEnv()` (Node 24.14 and 25.4 and later; verified on Node 24.18 and 26). This machine always
bypasses the proxy (`localhost`, `127.0.0.1` and `::1` are added to `NO_PROXY`), so a local API judge, Ollama or LM
Studio keeps working behind one.

An older Node has no such call. Node 22.21 and later, and 24.5 and later, honour `NODE_USE_ENV_PROXY=1` set before
Node starts (Node's own documentation; not run here), but Rigour cannot add this machine to the bypass afterwards: set
`NO_PROXY=localhost,127.0.0.1,::1` yourself as well. Without `NODE_USE_ENV_PROXY=1`, and on Node 22 before 22.21
(verified on 22.19), Rigour's own calls go direct. The team database connects over PostgreSQL, not HTTP, and is not
proxied. `rigour doctor` says whether proxy variables are honoured, whether calls to this machine would go through
the proxy, and when a value is not a URL Node accepts.

The agent CLIs, npm and git read proxy settings their own way.

## Every network call

Each row is what triggers the call and how to turn it off or redirect it.

| Call | Address | Triggered by | Off or redirected with |
| --- | --- | --- | --- |
| Update check | `registry.npmjs.org/@rigour-labs/cli/latest` | A CLI command, at most once a day; never in CI or in `rigour hooks` | `RIGOUR_UPDATE_CHECK=0`, `DO_NOT_TRACK`, `RIGOUR_OFFLINE=1` |
| Telemetry | `api.mixpanel.com` | Only after you opted in | `rigour telemetry off`, `RIGOUR_TELEMETRY=0`, `DO_NOT_TRACK`, `RIGOUR_OFFLINE=1` |
| Local model files and version check | `huggingface.co` | `--deep` without a key, `rigour deep pull`; the version check at most once a day | `HF_ENDPOINT`; `--model-path`; offline refuses |
| llama.cpp engine | `github.com/ggml-org/llama.cpp/releases` | The first local model run without a working `llama-cli` | Install `llama-cli` on `PATH`; offline refuses |
| Embedding model | `huggingface.co` (`Xenova/all-MiniLM-L6-v2`) | The first embedding after `rigour setup` installed the library | `HF_ENDPOINT`; `rigour setup --no-semantic`; offline uses the cache only |
| Semantic library install | Your npm registry | `rigour setup`, once, after a yes at a terminal, or with `--semantic` | npm's own registry setting; `--no-semantic` |
| Deprecated-dependencies registry | `registry.npmjs.org` | `rigour check`, only when `gates.deprecated_dependencies.enabled` is true | `gates.deprecated_dependencies.registry`; offline asks only that |
| `--deep` providers | The provider's API, Anthropic's through its SDK | `--deep`, `--pro`, `--max` or `-k` with a key | `--api-base-url`; offline refuses without it |
| API judge | `review.reviewer.api.url` | A review that names `api` in `reviewers` | The `url` itself |
| Reviewer CLIs | Each CLI's own endpoint | A review with the reviewer on | `ANTHROPIC_BASE_URL` or a cloud switch for claude, a provider `base_url` for codex; offline refuses a vendor endpoint |
| GitHub, through `gh` | `api.github.com`, or the `gh` host | The reviewer (the pull request and its reviews), `rigour outcomes` (CI results), the goal check, `rigour brief` (the pull request's goal), `rigour backtest init`, `rigour setup --github` (the default branch) | `GH_HOST`; `--blind` or `RIGOUR_REVIEWER_BLIND=1` for the reviewer; offline starts none unless gh's host is GitHub Enterprise (`GH_HOST`, or the one host every remote reaches, passed to gh) |
| GitHub API | `GITHUB_API_URL`, else `api.github.com` | `rigour learn-reviews`, `rigour review-post` | `GITHUB_API_URL`; offline refuses public GitHub |
| Team database | Your PostgreSQL host | Team mode configured: sync, team commands, Studio | Do not configure team mode |
| Agent hooks and the MCP server | Your npm registry, through `npx` | Every hook run resolves `@rigour-labs/cli@<version>` | npm's registry and cache; not refused by offline |
| Demo clone | The URL you give | `rigour demo --repo <url>` (`git clone --depth 1`) | Do not pass `--repo`; not refused by offline |

Rigour has a client for Cursor's Admin API (`api.cursor.com`), but no command, hook or MCP tool calls it in this
version.

### The GitHub action

`action.yml` runs in your workflow, so it uses the runner's network:

- **Installing the CLI.** With `enforcing: true`, it installs `@rigour-labs/cli@<version>` from
  `registry.npmjs.org` explicitly (ignoring the checkout's `.npmrc`) and verifies its registry signatures; that
  address cannot be redirected. Otherwise it runs the repository's own pinned install when it has one, else
  `npx --yes @rigour-labs/cli@<version>` through the runner's npm configuration, which an internal registry can
  serve.
- **GitHub.** The review reads the pull request and its reviews through `gh`, and `review-post` posts comments or a
  check run to `GITHUB_API_URL`, which GitHub Actions sets on every runner (your GitHub Enterprise server's API on
  one). Under `RIGOUR_OFFLINE=1` neither reaches public `github.com`, so set it in a workflow only on GitHub
  Enterprise.

## Checking what this machine would contact

`rigour doctor` has a **Network** section: whether offline mode is on and proxy variables are honoured, then every
address with its state (`●` on, `○` off, `✕` refused under offline), grouped as Rigour's own calls, each reviewer
CLI's endpoint, the team database's host, and the programs Rigour starts that use their own network settings (npm,
`npx`, `git clone`). Each line says where its address came from: Rigour's default, a variable, Rigour's settings, or
this checkout's `rigour.yml`. With offline off, it names what offline would refuse. URLs are shown
without a user, a password or a query, and the database as its host and port.
