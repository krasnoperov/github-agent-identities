#!/usr/bin/env node
import { readProfile } from '../lib/profile.mjs';
import { refresh } from '../lib/auth.mjs';

try {
  if (process.argv.length !== 3) throw new Error('Usage: refresh-token.mjs /absolute/profile.json');
  const identity = await refresh(await readProfile(process.argv[2]), {
    credentialsDir: process.env.CREDENTIALS_DIRECTORY,
  });
  console.log(`Refreshed ${identity.login}; expires ${identity.expiresAt}`);
} catch (error) {
  // Controlled errors contain no secrets; do not print causes or API responses.
  console.error(error.message);
  process.exitCode = 1;
}
