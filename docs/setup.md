# Set up independent writer and reviewer identities

## 1. Register the Apps

Create two Apps in [GitHub's App settings](https://github.com/settings/apps/new), with distinct names such as `example-code-writer` and `example-code-reviewer` (App slugs must be globally unique). A second token or installation for the same App does not create another bot identity.

These templates only mint credentials: disable webhooks and omit user OAuth callbacks unless your actual agent service needs them. Supply a homepage URL, choose who may install the App, and install each App on selected repositories. Start with a disposable repository.

Baseline repository permissions:

| Permission | Writer | Reviewer |
|-|-|-|
| Metadata | Read (automatic) | Read (automatic) |
| Contents | Read/write | Read |
| Pull requests | Read/write | Read/write |

Add Actions read permission if a role must read workflow logs, Actions write if it must rerun workflows, Checks write if it publishes check runs, and Workflows write if the writer must change workflow files. A reviewer that creates integration refs needs Contents write. Give each actual service the permissions it needs; the minimum reviewer can read code and submit reviews.

Download a private key for each App. Record its **App ID**, **slug**, and **installation ID**. The installation ID appears in the installation's settings URL; it is different from the App ID. The refresh script resolves the bot's numeric user ID from GitHub rather than assuming it equals the App ID.

References: [App registration](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app), [installation authentication](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/authenticating-as-a-github-app-installation).

## 2. Copy and adapt the templates

Requirements: an existing Unix user `agent`, Node.js 22+ at `/usr/bin/node`, Git, `gh` at `/usr/bin/gh`, Python 3, and a systemd version supporting `LoadCredentialEncrypted`. If the user or binary paths differ, edit **all** affected unit/config paths. Never replace the host's Node binary just to match these examples.

Clone this repository to `/opt/github-agent-identities` and leave the scripts owned by an administrator. Install the non-secret configuration:

```sh
sudo install -d -m 0755 /etc/github-agents
sudo install -m 0644 config/writer.example.json /etc/github-agents/writer.json
sudo install -m 0644 config/reviewer.example.json /etc/github-agents/reviewer.json
sudo install -m 0644 config/runtime.env.example /etc/github-agents/runtime.env
sudo install -d -o agent -g agent -m 0700 \
  /home/agent/.local/state/github-agents/writer \
  /home/agent/.local/state/github-agents/reviewer
```

Replace the IDs and slugs in the two JSON files. Keep a separate `ghConfigDir` for every role/installation. Leave `signing: null` until the unsigned setup works.

## 3. Give the rotator its private key

Use the host's systemd credential store. The names on `--name` must match `LoadCredentialEncrypted` exactly. Run the following locally on the target host, replacing the PEM paths with the downloaded keys:

```sh
sudo install -d -m 0700 /etc/credstore.encrypted
sudo systemd-creds encrypt --name=github-app-pem \
  /secure/path/writer.pem /etc/credstore.encrypted/github-app-writer.cred
sudo systemd-creds encrypt --name=github-app-pem \
  /secure/path/reviewer.pem /etc/credstore.encrypted/github-app-reviewer.cred
sudo chmod 0600 /etc/credstore.encrypted/github-app-writer.cred \
  /etc/credstore.encrypted/github-app-reviewer.cred
```

Keep the original keys in your chosen secret backup, outside the checkout. Remove deployment copies according to your normal key-handling process. The service reads the decrypted file exposed in `CREDENTIALS_DIRECTORY`; the agent launcher removes that variable from its child's environment. Shared Unix ownership still is not an isolation boundary.

Systemd's encryption is host policy, not a remote vault. Check [systemd-creds](https://www.freedesktop.org/software/systemd/man/latest/systemd-creds.html) for host-key/TPM support and recovery behavior. A copied encrypted credential is not automatically usable on a replacement machine.

## 4. Start rotation

```sh
sudo install -m 0644 systemd/github-app-token@.service systemd/github-app-token@.timer \
  /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl start github-app-token@writer.service github-app-token@reviewer.service
sudo systemctl enable --now github-app-token@writer.timer github-app-token@reviewer.timer
systemctl list-timers 'github-app-token@*'
```

The initial start must succeed before launching an agent. On each run the script signs an RS256 JWT, checks the App identity, resolves the bot user, and mints an installation token. It atomically replaces `hosts.yml` and writes non-secret `identity.json` metadata. Tokens stay in mode-0600 files under a mode-0700 directory.

The timer remints every 30 minutes. Failed refreshes leave the old token file intact and the service retries after 30 seconds. Old tokens still expire; repeated failures need attention. Errors deliberately omit response bodies and credentials. Check service status and the expiry in `identity.json`, not the contents of `hosts.yml`.

## 5. Launch under an explicit profile

Run these as the configured Unix user from the target checkout:

```sh
node /opt/github-agent-identities/bin/run-as.mjs /etc/github-agents/writer.json -- git fetch origin
node /opt/github-agent-identities/bin/run-as.mjs /etc/github-agents/writer.json -- gh pr list
node /opt/github-agent-identities/bin/run-as.mjs /etc/github-agents/reviewer.json -- gh pr view 123
```

Put the same launcher before an agent CLI, a persistent agent server, or an interactive shell. A shell startup file must not re-export personal tokens or overwrite the selected Git identity. The explicit shell example uses `bash --noprofile --norc` for that reason.

The launcher removes inherited `GH_TOKEN`/`GITHUB_TOKEN` and old runtime Git overrides, sets the selected `GH_CONFIG_DIR`, and installs `gh auth git-credential` through `GIT_CONFIG_COUNT` entries. GitHub SSH-style URLs are rewritten to HTTPS inside this process tree. No global config or repository config is changed.

Every new `gh` call, including Git's credential-helper invocation, reads the latest token file. A command already in flight does not change credentials mid-request. Do not export the token from `hosts.yml` into a shell or agent: that defeats rotation.

For a daemon, use this as its `ExecStart` prefix and arrange service ordering so the first token refresh has completed. Keep the token timer running independently for the daemon's whole lifetime.

## 6. Another account or organization

Copy a profile to `writer-other.json`, supply the other **installation ID**, and use a new directory ending in `writer-other/gh`. Create its parent directory and a `github-app-writer-other.cred` encrypted credential using the same App key. Enable the matching service/timer. Its bot identity remains the same; its repository access changes.

Invoke that profile for both `git` and `gh`. This template intentionally uses explicit selection instead of guessing from the current directory or parsing every CLI argument. A session needing multiple installations can invoke the launcher separately per operation. A service spanning many installations should select credentials per repository in its own execution layer.

## Stop or remove the setup

Stop the role's agent processes, disable its token timer and stop its token service, then revoke that App installation or key in GitHub as appropriate. Stopping a timer alone does not invalidate an already issued token. Remove its dedicated credential directory and encrypted credential once no longer needed. Global Git and human `gh` configuration were never modified.
