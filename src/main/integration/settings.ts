import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { AtomicJsonStore } from '../persistence/atomic-store';

const absolutePath = z.string().trim().min(1).refine(path.isAbsolute, 'Path must be absolute');
const optionalText = z.string().trim().min(1).nullable();

export const notificationPreferencesSchema = z
  .object({
    enabled: z.boolean(),
    captainInput: z.boolean(),
    taskCompletion: z.boolean(),
    taskFailure: z.boolean(),
    longTurnCompletion: z.boolean(),
    hideDetail: z.boolean(),
  })
  .strict();

export const productionSettingsSchema = z
  .object({
    schema: z.literal('qd.production-settings.v1'),
    firstmateCodeRoot: absolutePath.nullable(),
    firstmateHome: absolutePath.nullable(),
    projectsDirectory: absolutePath.nullable(),
    preferredHarness: z.enum(['opencode', 'claude', 'codex', 'pi', 'grok']),
    executablePath: absolutePath.nullable(),
    defaultModel: optionalText,
    defaultProfile: optionalText,
    runtimeBackend: z.enum(['firstmate', 'tmux', 'cmux', 'zellij', 'herdr', 'orca']),
    cmux: z
      .object({
        integration: z.enum(['disabled', 'auto', 'enabled']),
        executablePath: absolutePath.nullable(),
        useAmbientPassword: z.boolean(),
      })
      .strict(),
    notifications: notificationPreferencesSchema,
    completedTaskVisibility: z.enum(['recent', 'all', 'hidden']),
    logLevel: z.enum(['error', 'warn', 'info', 'debug']),
    theme: z.enum(['system', 'light', 'dark']),
    textSize: z.enum(['default', 'larger']),
  })
  .strict();
export type ProductionSettings = z.infer<typeof productionSettingsSchema>;

const productionSettingsFileSchema = productionSettingsSchema
  .extend({ firstmatePathProvenance: z.literal('quarterdeck') })
  .strict();
const readableProductionSettingsFileSchema = z.union([productionSettingsFileSchema, productionSettingsSchema]);

export type ProductionSettingsOverrides = Partial<{
  firstmateCodeRoot: string;
  firstmateHome: string;
  projectsDirectory: string;
  preferredHarness: ProductionSettings['preferredHarness'];
  executablePath: string;
  defaultModel: string;
  defaultProfile: string;
  runtimeBackend: ProductionSettings['runtimeBackend'];
  cmuxIntegration: ProductionSettings['cmux']['integration'];
  cmuxExecutablePath: string;
  completedTaskVisibility: ProductionSettings['completedTaskVisibility'];
  logLevel: ProductionSettings['logLevel'];
}>;

async function executableOnPath(name: string, environment: NodeJS.ProcessEnv): Promise<string | undefined> {
  for (const directory of (environment.PATH ?? '').split(path.delimiter)) {
    if (!directory) continue;
    const candidate = path.resolve(directory, name);
    try {
      await access(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Continue through the fixed PATH candidates.
    }
  }
  return undefined;
}

async function existingDirectory(candidate: string): Promise<string | undefined> {
  try {
    await access(candidate, constants.R_OK);
    return candidate;
  } catch {
    return undefined;
  }
}

function equivalentPaths(left: string | null | undefined, right: string | null | undefined): boolean {
  return left !== null && left !== undefined && right !== null && right !== undefined
    ? path.normalize(path.resolve(left)) === path.normalize(path.resolve(right))
    : left === right;
}

export function settingsOverridesFromEnvironment(environment: NodeJS.ProcessEnv): ProductionSettingsOverrides {
  const result: ProductionSettingsOverrides = {};
  const assign = <K extends keyof ProductionSettingsOverrides>(key: K, value: ProductionSettingsOverrides[K] | undefined) => {
    if (value !== undefined && value !== '') result[key] = value;
  };
  assign('firstmateCodeRoot', environment.QUARTERDECK_FIRSTMATE_ROOT);
  assign('firstmateHome', environment.QUARTERDECK_FIRSTMATE_HOME);
  assign('projectsDirectory', environment.QUARTERDECK_PROJECTS_DIRECTORY);
  assign('executablePath', environment.QUARTERDECK_OPENCODE_EXECUTABLE);
  assign('defaultModel', environment.QUARTERDECK_DEFAULT_MODEL);
  assign('defaultProfile', environment.QUARTERDECK_DEFAULT_PROFILE);
  const harness = environment.QUARTERDECK_PREFERRED_HARNESS;
  if (productionSettingsSchema.shape.preferredHarness.safeParse(harness).success) {
    assign('preferredHarness', harness as ProductionSettings['preferredHarness']);
  }
  const backend = environment.QUARTERDECK_RUNTIME_BACKEND;
  if (productionSettingsSchema.shape.runtimeBackend.safeParse(backend).success) {
    assign('runtimeBackend', backend as ProductionSettings['runtimeBackend']);
  }
  const cmux = environment.QUARTERDECK_CMUX_INTEGRATION;
  if (productionSettingsSchema.shape.cmux.shape.integration.safeParse(cmux).success) {
    assign('cmuxIntegration', cmux as ProductionSettings['cmux']['integration']);
  }
  assign('cmuxExecutablePath', environment.QUARTERDECK_CMUX_EXECUTABLE);
  const visibility = environment.QUARTERDECK_COMPLETED_TASK_VISIBILITY;
  if (productionSettingsSchema.shape.completedTaskVisibility.safeParse(visibility).success) {
    assign('completedTaskVisibility', visibility as ProductionSettings['completedTaskVisibility']);
  }
  const level = environment.QUARTERDECK_LOG_LEVEL;
  if (productionSettingsSchema.shape.logLevel.safeParse(level).success) {
    assign('logLevel', level as ProductionSettings['logLevel']);
  }
  return result;
}

export async function loadProductionSettings(options: {
  store: AtomicJsonStore;
  overrides?: ProductionSettingsOverrides;
  environment?: NodeJS.ProcessEnv;
  homeDirectory?: string;
}): Promise<ProductionSettings> {
  await options.store.initialize();
  const savedFile = await options.store.read('production-settings.v1.json', readableProductionSettingsFileSchema);
  const firstmatePathsWereSavedByQuarterdeck = savedFile !== undefined && 'firstmatePathProvenance' in savedFile;
  let saved: ProductionSettings | undefined;
  if (savedFile) {
    if ('firstmatePathProvenance' in savedFile) {
      const { firstmatePathProvenance: _firstmatePathProvenance, ...savedSettings } = savedFile;
      saved = productionSettingsSchema.parse(savedSettings);
    } else {
      saved = savedFile;
    }
  }
  const savedFirstmatePaths = firstmatePathsWereSavedByQuarterdeck ? saved : undefined;
  const environment = options.environment ?? process.env;
  const environmentOverrides = settingsOverridesFromEnvironment(environment);
  const overrides = { ...environmentOverrides, ...options.overrides };
  const homeDirectory = options.homeDirectory ?? os.homedir();
  const discoveredRoot =
    overrides.firstmateCodeRoot ??
    savedFirstmatePaths?.firstmateCodeRoot ??
    (await existingDirectory(path.join(homeDirectory, 'Documents', 'projects', 'firstmate')));
  const discoveredHome = overrides.firstmateHome ?? savedFirstmatePaths?.firstmateHome;
  const savedOrDefaultProjects =
    overrides.firstmateHome !== undefined && !equivalentPaths(overrides.firstmateHome, savedFirstmatePaths?.firstmateHome)
      ? path.join(overrides.firstmateHome, 'projects')
      : savedFirstmatePaths?.projectsDirectory;
  const executable =
    overrides.executablePath ?? saved?.executablePath ?? (await executableOnPath('opencode', environment));
  const cmuxExecutable =
    overrides.cmuxExecutablePath ??
    saved?.cmux.executablePath ??
    (await executableOnPath('cmux', environment)) ??
    (await existingDirectory('/Applications/cmux.app/Contents/Resources/bin/cmux'));

  const settings = productionSettingsSchema.parse({
    schema: 'qd.production-settings.v1',
    firstmateCodeRoot: discoveredRoot ?? null,
    firstmateHome: discoveredHome ?? null,
    projectsDirectory:
      overrides.projectsDirectory ??
      savedOrDefaultProjects ??
      (discoveredHome ? path.join(discoveredHome, 'projects') : null),
    preferredHarness: overrides.preferredHarness ?? saved?.preferredHarness ?? 'opencode',
    executablePath: executable ?? null,
    defaultModel: overrides.defaultModel ?? saved?.defaultModel ?? null,
    defaultProfile: overrides.defaultProfile ?? saved?.defaultProfile ?? null,
    runtimeBackend: overrides.runtimeBackend ?? saved?.runtimeBackend ?? 'firstmate',
    cmux: {
      integration: overrides.cmuxIntegration ?? saved?.cmux.integration ?? 'auto',
      executablePath: cmuxExecutable ?? null,
      useAmbientPassword: saved?.cmux.useAmbientPassword ?? true,
    },
    notifications: saved?.notifications ?? {
      enabled: true,
      captainInput: true,
      taskCompletion: true,
      taskFailure: true,
      longTurnCompletion: true,
      hideDetail: true,
    },
    completedTaskVisibility: overrides.completedTaskVisibility ?? saved?.completedTaskVisibility ?? 'recent',
    logLevel: overrides.logLevel ?? saved?.logLevel ?? 'info',
    theme: saved?.theme ?? 'system',
    textSize: saved?.textSize ?? 'default',
  });
  await options.store.write(
    'production-settings.v1.json',
    { ...settings, firstmatePathProvenance: 'quarterdeck' },
    productionSettingsFileSchema,
  );
  return settings;
}

export async function saveProductionSettings(store: AtomicJsonStore, settings: ProductionSettings): Promise<void> {
  await store.write(
    'production-settings.v1.json',
    { ...settings, firstmatePathProvenance: 'quarterdeck' },
    productionSettingsFileSchema,
  );
}

export function unconfiguredProductionSettings(): ProductionSettings {
  return productionSettingsSchema.parse({
    schema: 'qd.production-settings.v1',
    firstmateCodeRoot: null,
    firstmateHome: null,
    projectsDirectory: null,
    preferredHarness: 'opencode',
    executablePath: null,
    defaultModel: null,
    defaultProfile: null,
    runtimeBackend: 'firstmate',
    cmux: { integration: 'auto', executablePath: null, useAmbientPassword: true },
    notifications: {
      enabled: true,
      captainInput: true,
      taskCompletion: true,
      taskFailure: true,
      longTurnCompletion: true,
      hideDetail: true,
    },
    completedTaskVisibility: 'recent',
    logLevel: 'info',
    theme: 'system',
    textSize: 'default',
  });
}
