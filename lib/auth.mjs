import { createSign, randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

export function createJwt(appId, privateKey, now = Date.now()) {
  const seconds = Math.floor(now / 1000);
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const unsigned = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({
    iat: seconds - 60, exp: seconds + 540, iss: appId,
  })}`;
  const signer = createSign('RSA-SHA256');
  signer.update(unsigned);
  return `${unsigned}.${signer.sign(privateKey, 'base64url')}`;
}

async function atomicWrite(filename, contents) {
  const temporary = `${filename}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, contents, { mode: 0o600, flag: 'wx' });
    await rename(temporary, filename);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function refresh(profile, { credentialsDir, fetchImpl = fetch, now = Date.now() }) {
  if (!credentialsDir || !path.isAbsolute(credentialsDir)) throw new Error('CREDENTIALS_DIRECTORY is required');
  const pem = await readFile(path.join(credentialsDir, 'github-app-pem'), 'utf8');
  const jwt = createJwt(profile.appId, pem, now);
  async function request(endpoint, auth, method = 'GET') {
    const response = await fetchImpl(`https://api.github.com${endpoint}`, {
      method,
      signal: AbortSignal.timeout(20_000),
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(auth ? { Authorization: `Bearer ${auth}` } : {}),
      },
    });
    // Never log response bodies, authorization headers, or token-bearing objects.
    if (!response.ok) throw new Error(`GitHub request failed: HTTP ${response.status}`);
    try {
      return await response.json();
    } catch {
      throw new Error('GitHub returned invalid JSON');
    }
  }
  const app = await request('/app', jwt);
  if (app.slug !== profile.appSlug || String(app.id) !== profile.appId) {
    throw new Error('App key does not match profile');
  }
  const login = `${app.slug}[bot]`;
  const bot = await request(`/users/${encodeURIComponent(login)}`);
  if (!Number.isSafeInteger(bot.id) || bot.id < 1 || bot.login !== login || bot.type !== 'Bot') {
    throw new Error('Cannot resolve bot user identity');
  }
  const result = await request(`/app/installations/${profile.installationId}/access_tokens`, jwt, 'POST');
  if (typeof result.token !== 'string' || !/^[A-Za-z0-9_]+$/.test(result.token) ||
      !Number.isFinite(Date.parse(result.expires_at)) || Date.parse(result.expires_at) <= now + 60_000) {
    throw new Error('GitHub returned an invalid or nearly expired token');
  }
  await mkdir(profile.ghConfigDir, { recursive: true, mode: 0o700 });
  await chmod(profile.ghConfigDir, 0o700);
  await atomicWrite(path.join(profile.ghConfigDir, 'hosts.yml'),
    `github.com:\n    oauth_token: ${result.token}\n    user: ${login}\n    git_protocol: https\n`);
  const identity = {
    appId: profile.appId, installationId: profile.installationId,
    login, userId: bot.id, email: `${bot.id}+${login}@users.noreply.github.com`,
    expiresAt: result.expires_at, refreshedAt: new Date(now).toISOString(),
  };
  await atomicWrite(path.join(profile.ghConfigDir, 'identity.json'), `${JSON.stringify(identity, null, 2)}\n`);
  return identity;
}

export function buildAgentEnv(profile, identity, parent = process.env) {
  if (identity.appId !== profile.appId || identity.installationId !== profile.installationId ||
      identity.login !== `${profile.appSlug}[bot]` || !Number.isSafeInteger(identity.userId) || identity.userId < 1 ||
      identity.email !== `${identity.userId}+${identity.login}@users.noreply.github.com`) {
    throw new Error('Cached identity does not match profile; refresh credentials first');
  }
  const env = { ...parent };
  for (const key of Object.keys(env)) {
    if (/^GIT_CONFIG_(COUNT|KEY_\d+|VALUE_\d+|PARAMETERS)$/.test(key) ||
        ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN',
          'GH_HOST', 'GH_REPO', 'CREDENTIALS_DIRECTORY'].includes(key)) delete env[key];
  }
  // This launcher owns runtime Git overrides. Do not retain a parent's frozen
  // authorization header, credential helper, signing key, or unrelated GH_REPO.
  const shellQuote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
  const entries = [
    ['credential.helper', ''],
    ['credential.https://github.com.helper', ''],
    ['credential.https://github.com.helper', `!${shellQuote(profile.ghBin)} auth git-credential`],
    ['http.https://github.com/.extraheader', ''],
    ['url.https://github.com/.insteadOf', 'git@github.com:'],
    ['url.https://github.com/.insteadOf', 'ssh://git@github.com/'],
    ['url.https://github.com/.insteadOf', 'git://github.com/'],
    ['commit.gpgSign', profile.signing ? 'true' : 'false'],
    ['tag.gpgSign', profile.signing ? 'true' : 'false'],
  ];
  Object.assign(env, {
    GH_CONFIG_DIR: profile.ghConfigDir, GH_HOST: 'github.com',
    GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_NAME: identity.login, GIT_AUTHOR_EMAIL: identity.email,
    GIT_COMMITTER_NAME: identity.login, GIT_COMMITTER_EMAIL: identity.email,
  });
  if (profile.signing) {
    Object.assign(env, {
      GNUPGHOME: profile.signing.gpgHome,
      GIT_COMMITTER_NAME: profile.signing.committerName,
      GIT_COMMITTER_EMAIL: profile.signing.committerEmail,
    });
    entries.push(['gpg.format', 'openpgp'], ['gpg.program', profile.signing.gpgBin],
      ['user.signingKey', `${profile.signing.signingKey}!`]);
  }
  env.GIT_CONFIG_COUNT = String(entries.length);
  entries.forEach(([key, value], index) => {
    env[`GIT_CONFIG_KEY_${index}`] = key;
    env[`GIT_CONFIG_VALUE_${index}`] = value;
  });
  return env;
}
