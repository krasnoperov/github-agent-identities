// Explicit opt-in integration test: real GPG and Git, isolated temporary keys.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { buildAgentEnv } from '../lib/auth.mjs';

// Short path avoids Unix socket path limits on macOS.
const dir = await mkdtemp('/tmp/gai-sign-');
const home = path.join(dir, 'gpg');
const trustedHome = path.join(dir, 'trusted');
await mkdir(home, { mode: 0o700 });
await mkdir(trustedHome, { mode: 0o700 });
const base = { PATH: process.env.PATH, HOME: dir, GNUPGHOME: home,
  GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
const trusted = { ...base, GNUPGHOME: trustedHome };
const passphrase = randomBytes(24).toString('hex');
let helper;
let helperOutput = '';
function run(bin, args, env = base, input) {
  const result = spawnSync(bin, args, { cwd: dir, env, input, encoding: 'utf8', timeout: 30_000 });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}
async function waitForReady(count) {
  const deadline = Date.now() + 15_000;
  while ((helperOutput.match(/Signing key ready/g) ?? []).length < count) {
    if (helper.exitCode !== null || Date.now() > deadline) throw new Error('Signing cache helper did not become ready');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
try {
  const gpgBin = run('which', ['gpg']).trim();
  const ghBin = run('which', ['gh']).trim();
  const batch = ['--batch', '--pinentry-mode', 'loopback', '--passphrase-fd', '0'];
  run('gpg', [...batch, '--quick-generate-key', 'Test Signer <signer@example.invalid>', 'ed25519', 'cert', '1d'],
    trusted, passphrase);
  const primary = run('gpg', ['--with-colons', '--list-secret-keys'], trusted)
    .split('\n').find((line) => line.startsWith('fpr:')).split(':')[9];
  run('gpg', [...batch, '--quick-add-key', primary, 'ed25519', 'sign', '1d'], trusted, passphrase);
  const subkey = run('gpg', ['--with-colons', '--with-subkey-fingerprint', '--list-secret-keys'], trusted)
    .split('\n').filter((line) => line.startsWith('fpr:'))[1].split(':')[9];
  const exported = run('gpg', [...batch, '--armor', '--export-secret-subkeys', `${subkey}!`], trusted, passphrase);
  run('gpg', ['--batch', '--import'], base, exported);
  assert.match(run('gpg', ['--list-secret-keys']), /sec#/);
  const listing = run('gpg', ['--with-colons', '--with-keygrip', '--list-secret-keys']);
  const signingKey = listing.split('\n').filter((line) => line.startsWith('fpr:'))[1].split(':')[9];
  const keygrip = listing.split('\n').filter((line) => line.startsWith('grp:'))[1].split(':')[9];
  await writeFile(path.join(home, 'gpg-agent.conf'), 'allow-preset-passphrase\nno-allow-external-cache\n', { mode: 0o600 });
  run('gpgconf', ['--kill', 'gpg-agent']);
  const profile = { appId: '1', installationId: '2', appSlug: 'example-writer',
    ghConfigDir: path.join(dir, 'gh'), ghBin,
    signing: { gpgHome: home, gpgBin, signingKey, keygrip,
      committerName: 'Test Signer', committerEmail: 'signer@example.invalid' } };
  const identity = { appId: '1', installationId: '2', login: 'example-writer[bot]', userId: 3,
    email: '3+example-writer[bot]@users.noreply.github.com' };
  const profileFile = path.join(dir, 'profile.json');
  await writeFile(profileFile, JSON.stringify(profile));
  await writeFile(path.join(dir, 'gpg-passphrase'), passphrase, { mode: 0o600 });
  const libexec = decodeURIComponent(run('gpgconf', ['--list-dirs', 'libexecdir']).trim());
  helper = spawn('python3', [fileURLToPath(new URL('../bin/keep-signing-ready.py', import.meta.url)), profileFile], {
    env: { ...base, CREDENTIALS_DIRECTORY: dir, GPG_PRESET_BIN: path.join(libexec, 'gpg-preset-passphrase') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  helper.stdout.on('data', (data) => { helperOutput += data; });
  await waitForReady(1);
  const env = buildAgentEnv(profile, identity, base);
  run('git', ['init', '-q'], env);
  run('git', ['commit', '--allow-empty', '-m', 'signed test'], env);
  run('git', ['verify-commit', 'HEAD'], env);
  const before = run('git', ['rev-parse', 'HEAD'], env);
  const commit = run('git', ['cat-file', '-p', 'HEAD'], env);
  assert.match(commit, /author example-writer\[bot\]/);
  assert.match(commit, /committer Test Signer <signer@example.invalid>/);
  run('git', ['tag', '-a', 'signed-test', '-m', 'signed tag'], env);
  run('git', ['verify-tag', 'signed-test'], env);
  run('gpgconf', ['--kill', 'gpg-agent']);
  await waitForReady(2);
  run('git', ['tag', '-a', 'after-restart', '-m', 'cache recovered'], env);
  run('git', ['verify-tag', 'after-restart'], env);
  profile.signing.signingKey = '0'.repeat(40);
  const failed = spawnSync('git', ['commit', '--allow-empty', '-m', 'must fail'], {
    cwd: dir, env: buildAgentEnv(profile, identity, base), encoding: 'utf8', timeout: 30_000,
  });
  assert.notEqual(failed.status, 0);
  assert.equal(run('git', ['rev-parse', 'HEAD'], env), before);
  assert.ok(!helperOutput.includes(passphrase), 'Helper must not log passphrases');
  console.log('PASS: subkey-only import, protected-key cache, signed commit/tag, GPG-agent recovery, missing-key failure');
} finally {
  if (helper && helper.exitCode === null) {
    await new Promise((resolve) => { helper.once('exit', resolve); helper.kill('SIGTERM'); });
  }
  spawnSync('gpgconf', ['--kill', 'gpg-agent'], { env: base });
  spawnSync('gpgconf', ['--kill', 'gpg-agent'], { env: trusted });
  await rm(dir, { recursive: true, force: true });
}
