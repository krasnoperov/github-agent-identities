import assert from 'node:assert/strict';
import { generateKeyPairSync, verify } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { buildAgentEnv, createJwt, refresh } from '../lib/auth.mjs';
import { validateProfile } from '../lib/profile.mjs';

const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const now = Date.now();
const expires = new Date(now + 3_600_000).toISOString();

async function fixture(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'github-agents-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'github-app-pem'), keys.privateKey.export({ type: 'pkcs8', format: 'pem' }));
  const ghBin = spawnSync('which', ['gh'], { encoding: 'utf8' }).stdout.trim();
  assert.ok(path.isAbsolute(ghBin), 'Install gh to run the credential protocol tests');
  const profile = validateProfile({
    appId: '123', installationId: '456', appSlug: 'example-writer',
    ghConfigDir: path.join(dir, 'gh'), ghBin, signing: null,
  });
  const identity = { appId: '123', installationId: '456', login: 'example-writer[bot]', userId: 789,
    email: '789+example-writer[bot]@users.noreply.github.com', expiresAt: expires };
  const calls = [];
  function api(token = 'test_token_old') {
    return async (url, options) => {
      calls.push({ url, options });
      if (url.endsWith('/app')) return { ok: true, json: async () => ({ id: 123, slug: 'example-writer' }) };
      if (url.includes('/users/')) return { ok: true, json: async () => ({ id: 789, login: identity.login, type: 'Bot' }) };
      assert.equal(url, 'https://api.github.com/app/installations/456/access_tokens');
      assert.equal(options.method, 'POST');
      return { ok: true, json: async () => ({ token, expires_at: expires }) };
    };
  }
  return { dir, profile, identity, calls, api };
}

function git(args, options = {}) {
  const result = spawnSync('git', args, { encoding: 'utf8', ...options });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

test('JWT is verifiably signed and has bounded lifetime with clock skew allowance', () => {
  const [header, payload, signature] = createJwt('123', keys.privateKey, now).split('.');
  assert.equal(verify('RSA-SHA256', Buffer.from(`${header}.${payload}`), keys.publicKey,
    Buffer.from(signature, 'base64url')), true);
  assert.deepEqual(JSON.parse(Buffer.from(payload, 'base64url')), {
    iat: Math.floor(now / 1000) - 60, exp: Math.floor(now / 1000) + 540, iss: '123',
  });
});

test('refresh writes a private credential file and resolves bot user ID independently of App ID', async (t) => {
  const f = await fixture(t);
  const identity = await refresh(f.profile, { credentialsDir: f.dir, fetchImpl: f.api(), now });
  assert.equal(identity.email, f.identity.email);
  assert.equal(f.calls[1].options.headers.Authorization, undefined);
  const filename = path.join(f.profile.ghConfigDir, 'hosts.yml');
  assert.match(await readFile(filename, 'utf8'), /oauth_token: test_token_old/);
  assert.equal((await stat(filename)).mode & 0o777, 0o600);
  assert.equal((await stat(f.profile.ghConfigDir)).mode & 0o777, 0o700);
  assert.doesNotMatch(await readFile(path.join(f.profile.ghConfigDir, 'identity.json'), 'utf8'), /test_token_old/);
});

test('failed refresh preserves the last credential and never surfaces an API body', async (t) => {
  const f = await fixture(t);
  await refresh(f.profile, { credentialsDir: f.dir, fetchImpl: f.api(), now });
  const filename = path.join(f.profile.ghConfigDir, 'hosts.yml');
  const previous = await readFile(filename, 'utf8');
  await assert.rejects(refresh(f.profile, { credentialsDir: f.dir, now,
    fetchImpl: async () => ({ ok: false, status: 403, text: () => { throw Error('Must not read a secret body'); } }),
  }), { message: 'GitHub request failed: HTTP 403' });
  assert.equal(await readFile(filename, 'utf8'), previous);
});

test('App mismatch and invalid token responses fail before replacing credentials', async (t) => {
  const f = await fixture(t);
  await assert.rejects(refresh(f.profile, { credentialsDir: f.dir, now,
    fetchImpl: async () => ({ ok: true, json: async () => ({ id: 999, slug: 'wrong-app' }) }),
  }), /does not match/);
  const mock = f.api();
  await assert.rejects(refresh(f.profile, { credentialsDir: f.dir, now, fetchImpl: async (url, options) => {
    if (url.endsWith('/access_tokens')) return { ok: true, json: async () => ({ token: 'test', expires_at: 'not a date' }) };
    return mock(url, options);
  } }), /invalid or nearly expired/);
  await assert.rejects(stat(path.join(f.profile.ghConfigDir, 'hosts.yml')), { code: 'ENOENT' });
});

test('same agent environment reads a newly rotated token through actual git and gh', async (t) => {
  const f = await fixture(t);
  await refresh(f.profile, { credentialsDir: f.dir, fetchImpl: f.api(), now });
  const env = buildAgentEnv(f.profile, f.identity, {
    PATH: process.env.PATH, HOME: f.dir, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    GH_TOKEN: 'stale_parent_token', GITHUB_TOKEN: 'another_stale_token',
    CREDENTIALS_DIRECTORY: '/private/credentials',
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
    GIT_CONFIG_VALUE_0: 'Authorization: stale', GIT_CONFIG_PARAMETERS: 'old-config',
  });
  assert.equal(env.GH_TOKEN, undefined);
  assert.equal(env.GITHUB_TOKEN, undefined);
  assert.equal(env.CREDENTIALS_DIRECTORY, undefined);
  assert.equal(env.GIT_CONFIG_PARAMETERS, undefined);
  const credential = () => git(['credential', 'fill'], {
    env, cwd: f.dir, input: 'protocol=https\nhost=github.com\npath=owner/repo.git\n\n',
  });
  assert.match(credential(), /password=test_token_old/);
  await refresh(f.profile, { credentialsDir: f.dir, fetchImpl: f.api('test_token_new'), now });
  assert.match(credential(), /password=test_token_new/);
});

test('reviewer commits override inherited author and signing settings without editing global config', async (t) => {
  const f = await fixture(t);
  const globalConfig = path.join(f.dir, 'global');
  const globalText = '[user]\nname = Human\nemail = human@example.com\nsigningKey = MISSING\n[commit]\ngpgSign = true\n[tag]\ngpgSign = true\n';
  await writeFile(globalConfig, globalText);
  const env = buildAgentEnv(f.profile, f.identity, {
    PATH: process.env.PATH, HOME: f.dir, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: globalConfig,
    GIT_AUTHOR_NAME: 'Human', GIT_COMMITTER_EMAIL: 'human@example.com',
  });
  git(['init', '-q', f.dir], { env });
  git(['-C', f.dir, 'commit', '--allow-empty', '-m', 'test identity'], { env });
  const commit = git(['-C', f.dir, 'cat-file', '-p', 'HEAD'], { env });
  assert.match(commit, /author example-writer\[bot\] <789\+example-writer\[bot\]@users.noreply.github.com>/);
  assert.doesNotMatch(commit, /gpgsig|human@example.com/);
  assert.equal(await readFile(globalConfig, 'utf8'), globalText);
  git(['-C', f.dir, 'remote', 'add', 'origin', 'git@github.com:owner/repo.git'], { env });
  assert.equal(git(['-C', f.dir, 'remote', 'get-url', 'origin'], { env }).trim(), 'https://github.com/owner/repo.git');
});

test('launcher refuses expired credentials and propagates command exit status', async (t) => {
  const f = await fixture(t);
  await refresh(f.profile, { credentialsDir: f.dir, fetchImpl: f.api(), now });
  const filename = path.join(f.dir, 'profile.json');
  await writeFile(filename, JSON.stringify(f.profile));
  const launcher = fileURLToPath(new URL('../bin/run-as.mjs', import.meta.url));
  const command = () => spawnSync(process.execPath, [launcher, filename, '--', process.execPath, '-e',
    'if (process.env.GH_TOKEN) process.exit(9); process.exit(7);'], {
    env: { ...process.env, GH_TOKEN: 'stale' }, encoding: 'utf8',
  });
  assert.equal(command().status, 7);
  await writeFile(path.join(f.profile.ghConfigDir, 'identity.json'), JSON.stringify({ ...f.identity, expiresAt: '2000-01-01' }));
  const result = command();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /nearly expired/);
});
