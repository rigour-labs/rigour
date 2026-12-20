# Security policy

Rigour runs on developers' machines and in CI, reads source code and git history, and can refuse a push. A flaw in it
can matter to every repository it is set up in, so please report one privately.

## Reporting a vulnerability

Report it through GitHub's private vulnerability reporting:

1. Open the repository's [Security tab](https://github.com/rigour-labs/rigour/security).
2. Choose **Report a vulnerability**, or go straight to
   [the report form](https://github.com/rigour-labs/rigour/security/advisories/new).
3. Describe the problem, the version (`rigour --version`), how to reproduce it, and what an attacker could do with it.

Only the maintainers can read the report. Please do not open a public issue, a discussion or a pull request about a
vulnerability before a fix is released.

<!-- OWNER: to offer email as a second way to report, add a line here such as
     "If you cannot use GitHub, email <your security address>." No address is published yet. -->

## Supported versions

Security fixes are released for the newest version only: the one `npm install @rigour-labs/cli` installs (npm's
`latest` tag, currently 7.x). Release candidates under the `next` tag get the same fixes in their next candidate.
Older versions are not patched; upgrade to get a fix.

| Version | Security fixes |
| --- | --- |
| Newest 7.x release (`latest`) | Yes |
| Release candidates (`next`) | Yes, in the next candidate |
| Anything older | No |

This covers every package published from this repository: `@rigour-labs/cli`, `@rigour-labs/core`, `@rigour-labs/mcp`
and the `@rigour-labs/brain-*` packages, the GitHub Action in `action.yml`, and the Homebrew formula.

## What to expect

Rigour is maintained by a small team, so these are goals, not guarantees:

- an acknowledgement within 3 working days;
- a first assessment (whether we can reproduce it, and how severe we think it is) within 10 working days;
- a fix, a GitHub security advisory and a release note naming the affected versions once the fix is out. You are
  credited in the advisory unless you ask not to be.

If you do not hear back within a week, add a comment to your report.

## What counts

In scope: anything that lets a repository, a pull request or a model's output make Rigour run a command, read or send
data it should not, or let a real credential through a gate that says it refuses one; and anything in the published
packages that leaks a user's secrets or code.

Out of scope: a finding Rigour misses or reports wrongly (use the
[false positive](https://github.com/rigour-labs/rigour/issues/new/choose) form), and vulnerabilities in a dependency
that Rigour does not reach (report those to the dependency).

Every network call Rigour makes, what it stores and what it runs on your machine:
[Security, privacy and network use](docs/SECURITY.md).
