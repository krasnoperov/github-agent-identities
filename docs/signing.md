# Optional GPG signing

Authentication and signing solve different problems. The App token lets the writer push and open PRs. A GPG signature authenticates a commit. Neither is a human review.

The writer remains the Git author. A dedicated signer becomes the Git committer. Register that signer's public key and verify its email under the human account that owns the signing identity. GitHub checks the **committer email** against the key and account. The human's approval remains a distinct PR review.

## 1. Create a certificate away from the runner

On the trusted machine holding primary keys, create a dedicated GPG home and a certification-only primary key with one signing subkey. Use a real email address you control and can verify on GitHub. GPG prompts for a passphrase; do not put it in shell arguments.

```sh
export GNUPGHOME=/secure/path/writer-keyring
install -d -m 0700 "$GNUPGHOME"
gpg --quick-generate-key 'Code Writer Signer <code-writer@example.com>' ed25519 cert 0
gpg --list-secret-keys --with-subkey-fingerprint --with-keygrip
# Replace PRIMARY_FINGERPRINT with the primary fingerprint printed above.
gpg --quick-add-key PRIMARY_FINGERPRINT ed25519 sign 1y
gpg --list-secret-keys --with-subkey-fingerprint --with-keygrip
```

Record the **signing subkey fingerprint** and its **keygrip**. They are different identifiers. Keep the primary secret key, revocation certificate, and recoverable backups on the trusted machine. An optional certification by another personal key is a separate trust choice and is not required by GitHub verification.

Export the public certificate and only the selected secret signing subkey to protected files outside any repository:

```sh
umask 077
gpg --armor --output /secure/path/writer-public.asc --export PRIMARY_FINGERPRINT
gpg --armor --output /secure/path/writer-signing-subkey.asc \
  --export-secret-subkeys 'SIGNING_SUBKEY_FINGERPRINT!'
```

Replace the uppercase placeholders, keeping the `!`. Transfer the two exports through your chosen secure channel. Treat the secret subkey export as a credential. Do not copy it into this template repository.

## 2. Import on the runner

Run as `agent`:

```sh
install -d -m 0700 /home/agent/.gnupg-writer
GNUPGHOME=/home/agent/.gnupg-writer gpg --import /secure/path/writer-public.asc
GNUPGHOME=/home/agent/.gnupg-writer gpg --import /secure/path/writer-signing-subkey.asc
GNUPGHOME=/home/agent/.gnupg-writer gpg --list-secret-keys --with-subkey-fingerprint --with-keygrip
install -m 0600 /opt/github-agent-identities/config/gpg-agent.conf \
  /home/agent/.gnupg-writer/gpg-agent.conf
```

Verify the primary is marked `sec#` (secret primary unavailable), with the intended signing subkey available. If this is an existing GPG home, merge the cache settings instead of replacing its configuration. Remove temporary import files after preserving the intended backups. Plan renewal before the subkey expires; there is no unsigned fallback.

## 3. Configure the signed writer

Merge the `signing` object from `config/writer-signed.example.json` into the existing `/etc/github-agents/writer.json`. Keep the working App IDs, slug, and credential directory. Replace both placeholder fingerprints and the committer email/name.

The launcher sets `GNUPGHOME`, `GIT_COMMITTER_NAME`, and `GIT_COMMITTER_EMAIL`. Runtime Git config selects `openpgp`, the GPG executable, the exact `user.signingKey` with `!`, and `commit.gpgSign=true` / `tag.gpgSign=true`. Author fields still identify the App. A missing or unavailable key causes Git to fail.

Keep the reviewer unsigned (`signing: null`) unless it actually produces commits and has its own configured signer.

## 4. Make signing available unattended

Store the subkey passphrase as a systemd encrypted credential. This example prompts via `systemd-ask-password` and passes the response through stdin; it never places the passphrase on the command line or in an environment variable:

```sh
set -o pipefail
sudo systemd-ask-password 'Writer signing subkey passphrase:' | \
  sudo systemd-creds encrypt --name=gpg-passphrase - \
  /etc/credstore.encrypted/github-agent-signing-writer.cred
sudo chmod 0600 /etc/credstore.encrypted/github-agent-signing-writer.cred
sudo install -m 0644 systemd/github-agent-signing@.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now github-agent-signing@writer.service
journalctl -u github-agent-signing@writer.service -n 10
```

Check the installed `gpg-preset-passphrase` path and adjust `GPG_PRESET_BIN` in the unit if needed. Some distributions place GPG sockets under `/run/user/UID/`; adapt `XDG_RUNTIME_DIR`, service ordering, and `ReadWritePaths` to that host. The template otherwise uses the dedicated GPG home.

The helper checks `KEYINFO` every two seconds, starts the GPG agent when needed, and presets the selected keygrip using stdin from the credential file. It refreshes the cache hourly and repairs a lost cache. The supplied GPG configuration permits presets, with a two-hour normal cache lifetime and a one-day maximum. A running systemd unit alone is not proof that signing works: perform the signed-commit acceptance check before launching work.

This makes a signing key usable by unattended software. Processes that can access that Unix user's GPG socket can also request signatures; the passphrase is not an approval prompt for each commit.

## 5. Register the public key and email

In the human GitHub account's settings, verify the committer email and add `writer-public.asc` as a GPG public key. Only the public certificate is uploaded. Then push a signed test commit using the writer App and inspect the exact SHA's verification object. GitHub should associate the author with the App and the committer with the account owning the verified email/key.

References: [verified email matching](https://docs.github.com/en/authentication/troubleshooting-commit-signature-verification/using-a-verified-email-address-in-your-gpg-key), [Git signing-key configuration](https://docs.github.com/en/authentication/managing-commit-signature-verification/telling-git-about-your-signing-key), [GPG passphrase presets](https://www.gnupg.org/documentation/manuals/gnupg/gpg_002dpreset_002dpassphrase.html).
