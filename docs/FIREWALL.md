# Approving exact files for an agent session (experimental)

`rigour firewall` is experimental: `rigour help --all` marks it so, and its commands and output may change between
releases. This page covers one part of it, approving an agent session to edit a few sensitive files. The design is in
[ADR 001: the agent transaction firewall](./adr/001-agent-transaction-firewall.md).

## Approve exact sensitive files for an agent session

From the root of the agent's worktree, issue a short-lived grant from the operator's terminal.

```bash
RIGOUR_SCOPE_SESSION_KEY="$(rigour firewall scope-grant --agent release-session \
  --paths .github/workflows/sca.yml .github/dependabot.yml --ttl 600)"
export RIGOUR_SCOPE_SESSION_KEY
export RIGOUR_AGENT_ID=release-session
```

Pass these variables to that session's Rigour MCP server and edit hooks. Keep the key out of prompts and logs.
The agent registers the exact paths through `rigour_agent_register` with the same agent ID. If the worktree has
an `operator-scopes.json` allowlist, the claim must also satisfy it. Quality and secret checks still run for
approved edits. Run `rigour firewall scope-revoke` from the same worktree with the key set to end approval early.

For an approval host, run `rigour firewall scope-grant --json` with the approved agent ID and exact paths
after the human approves the task. Run it with the approved worktree root as the subprocess working directory.
Read `sessionKey` from stdout and set `RIGOUR_SCOPE_SESSION_KEY` and `RIGOUR_AGENT_ID` only in the approved
session's Rigour processes. To withdraw that approval, run `rigour firewall scope-revoke --json` in the same
worktree with the same key in the environment. The command returns `{"revoked":true}` on success.

Rigour stores grants in its user control directory outside the worktree. The host must keep that directory and the
operator's terminal outside the agent's write access and keep each session's environment private. Local edit hooks
report scope violations after the edit. Use host filesystem controls if the edit itself must be prevented.
