import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AtomicJsonStore } from '../../src/main/persistence/atomic-store';
import { validateFirstmateInstallation } from '../../src/main/integration/installation';
import { SafeLogger } from '../../src/main/integration/logger';
import { credentialEnvironmentValues, Redactor } from '../../src/main/integration/redaction';
import {
  loadProductionSettings,
  productionSettingsSchema,
  settingsOverridesFromEnvironment,
  unconfiguredProductionSettings,
} from '../../src/main/integration/settings';
import { openCodeServerEnvironment } from '../../src/main/integration/opencode-primary-session-adapter';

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
  it('requires Quarterdeck-specific consent instead of inheriting an ambient Firstmate home', () => {
    const ambient = settingsOverridesFromEnvironment({
      FM_HOME: '/private/live-firstmate',
      FM_ROOT_OVERRIDE: '/private/live-code',
      FM_PROJECTS_OVERRIDE: '/private/live-projects',
    });
    expect(ambient).not.toHaveProperty('firstmateHome');
    expect(ambient).not.toHaveProperty('firstmateCodeRoot');
    expect(ambient).not.toHaveProperty('projectsDirectory');

    expect(settingsOverridesFromEnvironment({
      QUARTERDECK_FIRSTMATE_HOME: '/explicit/firstmate-home',
      QUARTERDECK_FIRSTMATE_ROOT: '/explicit/firstmate-code',
      QUARTERDECK_PROJECTS_DIRECTORY: '/explicit/projects',
    })).toMatchObject({
      firstmateHome: '/explicit/firstmate-home',
      firstmateCodeRoot: '/explicit/firstmate-code',
      projectsDirectory: '/explicit/projects',
    });
  });

  it('does not treat unprovenanced legacy Firstmate paths as consent', async () => {
    const root = await makeRoot();
    const store = new AtomicJsonStore(path.join(root, 'app-data'));
    await store.initialize();
    await store.write(
      'production-settings.v1.json',
      {
        ...unconfiguredProductionSettings(),
        firstmateCodeRoot: '/legacy/ambient-code',
        firstmateHome: '/legacy/ambient-home',
        projectsDirectory: '/legacy/ambient-projects',
        defaultModel: 'saved/model',
        theme: 'dark',
      },
      productionSettingsSchema,
    );

    const settings = await loadProductionSettings({
      store,
      homeDirectory: path.join(root, 'empty-user-home'),
      environment: {
        PATH: '',
        FM_ROOT_OVERRIDE: '/legacy/ambient-code',
        FM_HOME: '/legacy/ambient-home',
        FM_PROJECTS_OVERRIDE: '/legacy/ambient-projects',
      },
    });

    expect(settings).toMatchObject({
      firstmateCodeRoot: null,
      firstmateHome: null,
      projectsDirectory: null,
      defaultModel: 'saved/model',
      theme: 'dark',
    });
    expect(JSON.parse(await readFile(path.join(root, 'app-data', 'production-settings.v1.json'), 'utf8'))).toMatchObject({
      firstmatePathProvenance: 'quarterdeck',
      firstmateCodeRoot: null,
      firstmateHome: null,
      projectsDirectory: null,
    });
  });

  it('defaults projects under an explicitly supplied new home instead of retaining saved projects', async () => {
    const root = await makeRoot();
    const store = new AtomicJsonStore(path.join(root, 'app-data'));
    const oldHome = path.join(root, 'old-home');
    const newHome = path.join(root, 'new-home');
    const oldProjects = path.join(root, 'custom-old-projects');
    await loadProductionSettings({
      store,
      homeDirectory: path.join(root, 'empty-user-home'),
      environment: { PATH: '' },
      overrides: {
        firstmateHome: oldHome,
        projectsDirectory: oldProjects,
      },
    });
    await expect(
      loadProductionSettings({
        store,
        homeDirectory: path.join(root, 'empty-user-home'),
        environment: { PATH: '' },
      }),
    ).resolves.toMatchObject({ firstmateHome: oldHome, projectsDirectory: oldProjects });

    const equivalentHome = `${oldHome}${path.sep}nested${path.sep}..${path.sep}`;
    await expect(
      loadProductionSettings({
        store,
        homeDirectory: path.join(root, 'empty-user-home'),
        environment: { PATH: '' },
        overrides: { firstmateHome: equivalentHome },
      }),
    ).resolves.toMatchObject({ firstmateHome: equivalentHome, projectsDirectory: oldProjects });

    const settings = await loadProductionSettings({
      store,
      homeDirectory: path.join(root, 'empty-user-home'),
      environment: { PATH: '' },
      overrides: { firstmateHome: newHome },
    });

    expect(settings.firstmateHome).toBe(newHome);
    expect(settings.projectsDirectory).toBe(path.join(newHome, 'projects'));
  });

  it('scopes the OpenCode child environment to explicit paths and approved credentials', () => {
    const environment = openCodeServerEnvironment(
      {
        PATH: '/safe/bin',
        HOME: '/safe/home',
        OPENAI_API_KEY: 'approved-provider-value',
        CMUX_SOCKET_PASSWORD: 'must-not-cross',
        QUARTERDECK_TEST_PASSWORD: 'must-not-cross-either',
      },
      {
        cwd: '/explicit/firstmate-code',
        home: '/explicit/firstmate-home',
        projectsDirectory: '/explicit/firstmate-home/projects',
        password: 'broker-secret',
      },
    );
    expect(environment).toMatchObject({
      PATH: '/safe/bin',
      HOME: '/safe/home',
      FM_ROOT_OVERRIDE: '/explicit/firstmate-code',
      FM_HOME: '/explicit/firstmate-home',
      FM_PROJECTS_OVERRIDE: '/explicit/firstmate-home/projects',
      OPENCODE_SERVER_PASSWORD: 'broker-secret',
      OPENAI_API_KEY: 'approved-provider-value',
    });
    expect(environment.CMUX_SOCKET_PASSWORD).toBeUndefined();
    expect(environment.QUARTERDECK_TEST_PASSWORD).toBeUndefined();
  });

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
