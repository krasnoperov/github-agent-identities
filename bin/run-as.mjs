#!/usr/bin/env node
import { readFile, access } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { readProfile } from '../lib/profile.mjs';
import { buildAgentEnv } from '../lib/auth.mjs';

try {
  const [filename, separator, command, ...args] = process.argv.slice(2);
  if (separator !== '--' || !command) throw new Error('Usage: run-as.mjs PROFILE.json -- COMMAND [ARGS...]');
  const profile = await readProfile(filename);
  const identity = JSON.parse(await readFile(path.join(profile.ghConfigDir, 'identity.json'), 'utf8'));
  if (!Number.isFinite(Date.parse(identity.expiresAt)) || Date.parse(identity.expiresAt) <= Date.now() + 60_000) {
    throw new Error('Token is missing or nearly expired; start/check the refresh service');
  }
  await access(path.join(profile.ghConfigDir, 'hosts.yml'));
  const child = spawn(command, args, { env: buildAgentEnv(profile, identity), stdio: 'inherit' });
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(signal, () => child.kill(signal));
  }
  child.once('error', () => { console.error('Could not start requested command'); process.exitCode = 1; });
  child.once('exit', (code, signal) => {
    process.exitCode = code ?? ({ SIGINT: 130, SIGTERM: 143, SIGHUP: 129 }[signal] ?? 1);
  });
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
