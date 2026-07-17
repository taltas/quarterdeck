import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AtomicJsonStore } from '../../src/main/persistence/atomic-store';
import { validateFirstmateInstallation } from '../../src/main/integration/installation';
import { SafeLogger } from '../../src/main/integration/logger';
import { credentialEnvironmentValues, Redactor } from '../../src/main/integration/redaction';
import { loadProductionSettings, productionSettingsSchema } from '../../src/main/integration/settings';

const roots: string[] = [];

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'quarterdeck-foundations-'));
  roots.push(root);
  return root;
}

async function makeInstallation(root: string): Promise<{ codeRoot: string; home: string }> {
  const codeRoot = path.join(root, 'firstmate-code');
  const home = path.join(root, 'firstmate-home');
  await mkdir(path.join(codeRoot, 'bin'), { recursive: true });
  for (const child of ['state', 'data', 'config', 'projects']) await mkdir(path.join(home, child), { recursive: true });
  const snapshot = path.join(codeRoot, 'bin', 'fm-fleet-snapshot.sh');
  await writeFile(snapshot, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  await chmod(snapshot, 0o700);
  return { codeRoot, home };
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('production settings and installation validation', () => {
  it('discovers only bounded defaults and validates every production setting', async () => {
    const root = await makeRoot();
    const { codeRoot, home } = await makeInstallation(root);
    const store = new AtomicJsonStore(path.join(root, 'app-data'));
    const settings = await loadProductionSettings({
      store,
      homeDirectory: path.join(root, 'empty-user-home'),
      environment: { PATH: '' },
      overrides: {
        firstmateCodeRoot: codeRoot,
        firstmateHome: home,
        projectsDirectory: path.join(home, 'projects'),
        preferredHarness: 'opencode',
        executablePath: '/usr/bin/false',
        defaultModel: 'fixture/model',
        defaultProfile: 'firstmate',
        runtimeBackend: 'cmux',
        cmuxIntegration: 'disabled',
        completedTaskVisibility: 'all',
        logLevel: 'debug',
      },
    });
    expect(productionSettingsSchema.parse(settings)).toMatchObject({
      firstmateCodeRoot: codeRoot,
      firstmateHome: home,
      preferredHarness: 'opencode',
      defaultModel: 'fixture/model',
      runtimeBackend: 'cmux',
      completedTaskVisibility: 'all',
      logLevel: 'debug',
      notifications: { hideDetail: true },
    });
    await expect(validateFirstmateInstallation(settings)).resolves.toMatchObject({
      codeRoot: await realpath(codeRoot),
      home: await realpath(home),
      snapshotExecutable: await realpath(path.join(codeRoot, 'bin', 'fm-fleet-snapshot.sh')),
    });
  });

  it('returns typed installation errors and never treats an invalid snapshot path as launchable', async () => {
    const root = await makeRoot();
    const { codeRoot, home } = await makeInstallation(root);
    const settings = productionSettingsSchema.parse({
      schema: 'qd.production-settings.v1',
      firstmateCodeRoot: codeRoot,
      firstmateHome: home,
      projectsDirectory: path.join(home, 'projects'),
      preferredHarness: 'opencode',
      executablePath: '/usr/bin/false',
      defaultModel: null,
      defaultProfile: null,
      runtimeBackend: 'firstmate',
      cmux: { integration: 'disabled', executablePath: null, useAmbientPassword: false },
      notifications: {
        enabled: true,
        captainInput: true,
        taskCompletion: true,
        taskFailure: true,
        longTurnCompletion: true,
        hideDetail: false,
      },
      completedTaskVisibility: 'recent',
      logLevel: 'info',
      theme: 'system',
      textSize: 'default',
    });
    await rm(path.join(codeRoot, 'bin', 'fm-fleet-snapshot.sh'));
    await expect(validateFirstmateInstallation(settings)).rejects.toMatchObject({
      code: 'snapshot-missing',
    });

    await writeFile(path.join(codeRoot, 'bin', 'fm-fleet-snapshot.sh'), '#!/bin/sh\nexit 0\n', { mode: 0o600 });
    await chmod(path.join(codeRoot, 'bin', 'fm-fleet-snapshot.sh'), 0o600);
    await expect(validateFirstmateInstallation(settings)).rejects.toMatchObject({
      code: 'snapshot-not-executable',
    });

    await chmod(path.join(codeRoot, 'bin', 'fm-fleet-snapshot.sh'), 0o700);
    await rm(path.join(home, 'config'), { recursive: true });
    await expect(validateFirstmateInstallation(settings)).rejects.toMatchObject({
      code: 'home-structure-invalid',
    });
  });
});

describe('diagnostic redaction boundary', () => {
  it('removes credential values, sensitive keys, headers, URL userinfo, private paths, environments, and captain text', async () => {
    const root = await makeRoot();
    const canaries = {
      OPENAI_API_KEY: 'sk-proj-OPENAI_CANARY_123456',
      CMUX_SOCKET_PASSWORD: 'CMUX_CANARY_PASSWORD_123456',
      GH_TOKEN: 'ghp_GITHUB_CANARY_123456',
    };
    const privatePath = path.join(root, 'private-home');
    const redactor = new Redactor({
      knownSecrets: credentialEnvironmentValues(canaries),
      privatePaths: [privatePath],
    });
    const logger = new SafeLogger(path.join(root, 'logs', 'quarterdeck.log'), 'debug', redactor);
    await logger.initialize();
    logger.log('error', 'fixture.failure', {
      Authorization: `Bearer ${canaries.OPENAI_API_KEY}`,
      callback: `https://captain:${canaries.CMUX_SOCKET_PASSWORD}@example.invalid/hook?token=${canaries.GH_TOKEN}`,
      path: `${privatePath}/state/task.meta`,
      environment: canaries,
      captainMessage: 'raw captain request that must not enter logs',
      nested: { provider_api_key: canaries.OPENAI_API_KEY },
    });
    await logger.flush();
    const log = await readFile(path.join(root, 'logs', 'quarterdeck.log'), 'utf8');
    for (const canary of Object.values(canaries)) expect(log).not.toContain(canary);
    expect(log).not.toContain(privatePath);
    expect(log).not.toContain('raw captain request');
    expect(log).toContain('<redacted>');
    expect(log).toContain('<environment-omitted>');
    expect(log).toContain('<private-content-omitted>');
  });
});
