# Verify the outcome in a disposable repository

Run the automated tests first. These checks additionally need real App installations, permissions, and the configured host. They create commits, a branch, a PR, and reviews only when you run the commands yourself. Do not merge the test PR.

## Writer attribution and Git transport

From a disposable repository installed for both Apps, enter a writer shell:

```sh
node /opt/github-agent-identities/bin/run-as.mjs /etc/github-agents/writer.json -- bash --noprofile --norc
git switch -c identity-smoke-test
git commit --allow-empty -m 'test: verify agent identity'
git show -s --format='author: %an <%ae>%ncommitter: %cn <%ce>' HEAD
# When signing is configured:
git verify-commit HEAD
git push -u origin HEAD
gh pr create --title 'Test agent identities' --body 'Disposable identity verification; do not merge.'
git rev-parse HEAD
exit
```

Record the PR number and exact SHA. Check the PR's `user.login`, not just the Git author name. Do not use `gh api user` as an installation-token identity test; that is a user-token endpoint.

## Independent reviewer and human approval

Have the reviewer inspect the test PR under its profile, then submit a review under that same profile:

```sh
node /opt/github-agent-identities/bin/run-as.mjs /etc/github-agents/reviewer.json -- \
  gh pr review PR_NUMBER --approve --body 'Reviewed the disposable identity test.'
```

Review and approve separately from the human's browser/account. Retrieve evidence without printing tokens:

```sh
node /opt/github-agent-identities/bin/run-as.mjs /etc/github-agents/writer.json -- \
  gh api repos/OWNER/REPO/pulls/PR_NUMBER --jq '{author: .user.login, head: .head.sha}'
node /opt/github-agent-identities/bin/run-as.mjs /etc/github-agents/writer.json -- \
  gh api repos/OWNER/REPO/pulls/PR_NUMBER/reviews \
  --jq '.[] | {actor: .user.login, state, commit_id}'
node /opt/github-agent-identities/bin/run-as.mjs /etc/github-agents/writer.json -- \
  gh api repos/OWNER/REPO/commits/EXACT_SHA \
  --jq '{author: .author.login, committer: .committer.login, verified: .commit.verification.verified, reason: .commit.verification.reason}'
```

Expected: the writer App owns the PR; the reviewer App and human can record separate `APPROVED` reviews on the intended SHA. With signing enabled and the public key/email registered, the exact commit reports `verified: true` and `reason: valid`.

Ability to submit a review and satisfying merge policy are separate. Check the actual repository ruleset/branch protection, required checks, reviewer eligibility, stale-review behavior, and any requirement that the last push be approved by someone else. A raw count of two approvals does not necessarily mean “one human and one agent.” Enforce that distinction explicitly in the integration gate if required. These templates do not weaken repository rules or add bypass permissions.

## Rotation across a long session

Keep a writer shell or agent alive across a token refresh and beyond the original token's one-hour lifetime. Invoke `gh pr view PR_NUMBER` and `git ls-remote origin HEAD` again from that **same process tree**. Check `identity.json`'s refresh/expiry times and the timer's service status. Neither `GH_TOKEN` nor `GITHUB_TOKEN` should be set in that shell.

Test a failed refresh using a **separate disposable profile**, and confirm the service reports a failure without writing credentials to logs. Existing credentials should remain on disk, but they will expire. There must be no fallback to personal authentication. Restore the test profile afterward.

## Signing recovery and failure

In a disposable GPG home, test commit and annotated-tag signatures, stop/restart that home's GPG agent, and confirm the cache service restores signing. Never kill a shared production GPG agent just to test this. Change a disposable profile to a nonexistent signing fingerprint: commit creation should fail and `HEAD` should remain unchanged.

The optional `node test-support/signing-smoke.mjs` generates a protected throwaway certificate, imports only its signing subkey into an isolated runner home, starts the cache helper with a temporary credential file, and verifies commit/tag signing, cache recovery after a GPG-agent restart, and missing-key failure. It does not verify systemd's encrypted credential delivery or boot behavior. Exercise a service restart and, in a planned maintenance window, a host reboot before relying on unattended recovery.
