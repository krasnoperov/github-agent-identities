# GitHub identities for coding agents

A coding agent opens a pull request. A different agent reviews it. A human can approve it too. Git and GitHub CLI use the intended App identity throughout a long session, and the writer can optionally sign commits with a dedicated GPG subkey.

These are project-neutral templates extracted from a working Linux host setup. They don't install an agent, run reviews, or change repository merge rules. Use them with any process that runs ordinary `git` and `gh` commands.

| Problem | Template |
|-|-|
| A PR opened using a human token belongs to that human | Separate writer and reviewer GitHub Apps |
| Installation tokens expire after one hour | A systemd service and 30-minute timer per installation |
| Long-lived agents inherit stale environment tokens | A launcher that points to a rotating `GH_CONFIG_DIR` |
| Git needs the same credentials as `gh` | A process-scoped `gh auth git-credential` helper |
| A second installation needs a different token | A separate profile and explicit launcher invocation |
| App authentication does not sign local commits | Optional GPG signing with separate author and committer |
| Unattended signing needs a ready key after restart | A GPG cache helper using encrypted systemd credentials |

## Start here

1. Follow [setup](docs/setup.md) to register two Apps, install them on a sandbox repository, and configure token rotation.
2. Run commands or an entire agent session under a profile:

   ```sh
   node /opt/github-agent-identities/bin/run-as.mjs /etc/github-agents/writer.json -- gh pr create
   node /opt/github-agent-identities/bin/run-as.mjs /etc/github-agents/reviewer.json -- gh pr view 123
   # Launch an interactive shell; every child inherits the selected identity.
   node /opt/github-agent-identities/bin/run-as.mjs /etc/github-agents/writer.json -- bash --noprofile --norc
   ```

3. Add [GPG signing](docs/signing.md) if locally signed commits are part of the requirement.
4. Run the [acceptance checks](docs/verification.md) in a disposable repository before using the setup for real work.

## Scope

- Linux with systemd encrypted credentials, Node.js 22+, Git, GitHub CLI, Python 3, and optionally GnuPG 2. The unit paths target a Debian-style installation and an existing `agent` user. Adapt them before installation.
- GitHub.com only. Each profile selects **one App installation**. An interactive human shell launched under `writer.json` also acts as that App; the launcher does not detect whether a person or model typed a command.
- The human's account remains separate, for example in a browser or on another machine. No human PAT is required by the templates.
- `signing: null` explicitly disables commit/tag signing in that session. A configured signer has no unsigned fallback.
- Profiles isolate attribution and credential selection, not processes with access to the same Unix account. Use separate OS users or machines if the writer must be unable to access reviewer credentials or signing sockets.
- The launcher controls runtime Git overrides. Start with remotes and repository configs that contain no embedded tokens, URL-specific authorization headers, or separate credential helpers. It does not audit or rewrite arbitrary existing repository configuration.
- A signature verifies a key's use. It does not prove that a human reviewed a commit. The human's PR review is a separate event.

## Files

`config/` contains unsigned writer/reviewer profiles, an optional signed-writer profile, and GPG settings. `systemd/` contains token rotation and signing-cache units. `bin/` contains the three entrypoints; `lib/` contains token and session logic. There are no runtime npm dependencies.

## Development

```sh
node --test
```

The tests exercise JWT signing, token replacement, failures, inherited credential removal, Git's actual credential protocol, and unsigned reviewer commits. Git and `gh` must be on `PATH`. Run the optional signing smoke test on a host with GnuPG:

```sh
node test-support/signing-smoke.mjs
```

The tests create temporary repositories and throwaway keys. They do not contact GitHub or use personal credentials. Live App permissions, repository rules, and systemd host integration require the separate acceptance checks.

Companion post: [I wanted to approve my agent's pull request](https://github.com/krasnoperov/blog/blob/8f59db504a06c3548261b399eaf47c6b0063b24c/src/shared/content/posts/github-agent-identities.md).
