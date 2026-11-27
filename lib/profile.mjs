import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';

export function validateProfile(profile) {
  const text = (value, label) => {
    if (typeof value !== 'string' || !value.trim() || /[\r\n\0]/.test(value)) {
      throw new Error(`Invalid ${label}`);
    }
    return value;
  };
  const absolute = (value, label) => {
    if (!isAbsolute(text(value, label))) throw new Error(`${label} must be absolute`);
  };
  if (!profile || typeof profile !== 'object') throw new Error('Expected a profile object');
  for (const key of ['appId', 'installationId']) {
    if (!/^\d+$/.test(text(profile[key], key))) throw new Error(`Invalid ${key}`);
  }
  if (!/^[a-z0-9-]+$/.test(text(profile.appSlug, 'appSlug'))) throw new Error('Invalid appSlug');
  absolute(profile.ghConfigDir, 'ghConfigDir');
  absolute(profile.ghBin, 'ghBin');
  if (profile.signing !== null) {
    const s = profile.signing;
    if (!s || typeof s !== 'object') throw new Error('Set signing to an object or null');
    absolute(s.gpgHome, 'signing.gpgHome');
    absolute(s.gpgBin, 'signing.gpgBin');
    if (!/^[A-Fa-f0-9]{40}$/.test(s.signingKey)) throw new Error('Expected full signing subkey fingerprint');
    if (!/^[A-Fa-f0-9]{40}$/.test(s.keygrip)) throw new Error('Expected full signing subkey keygrip');
    text(s.committerName, 'signing.committerName');
    if (!/^[^\s<>@]+@[^\s<>@]+$/.test(text(s.committerEmail, 'signing.committerEmail'))) {
      throw new Error('Invalid committer email');
    }
  }
  return profile;
}

export async function readProfile(filename) {
  return validateProfile(JSON.parse(await readFile(filename, 'utf8')));
}
