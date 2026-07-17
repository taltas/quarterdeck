import type { FocusTaskResult } from '../../shared/contracts';
import { SpawnCommandRunner, safeChildEnvironment, type CommandRunner } from './command';
import type { TaskAssociation } from './fleet-snapshot-source';
import type { ProductionSettings } from './settings';

export type CmuxProbe =
  | { state: 'available'; version: string; capabilities?: string }
  | { state: 'unavailable'; reason: string };

type Workspace = { id: string; title: string; windowId: string };

function objectValue(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

export class CmuxAdapter {
  private readonly runner: CommandRunner;
  private readonly environment: NodeJS.ProcessEnv;

  constructor(
    private readonly settings: ProductionSettings['cmux'],
    options: { runner?: CommandRunner; environment?: NodeJS.ProcessEnv } = {},
  ) {
    this.runner = options.runner ?? new SpawnCommandRunner();
    const source = options.environment ?? process.env;
    this.environment = safeChildEnvironment(source, {
      CMUX_QUIET: '1',
      CMUX_SOCKET_PASSWORD: settings.useAmbientPassword ? source.CMUX_SOCKET_PASSWORD : undefined,
    });
  }

  async probe(): Promise<CmuxProbe> {
    if (this.settings.integration === 'disabled') return { state: 'unavailable', reason: 'cmux integration is disabled.' };
    if (!this.settings.executablePath) return { state: 'unavailable', reason: 'The cmux command is not installed.' };
    try {
      const version = await this.run(['version'], 2_000);
      const ping = await this.run(['ping'], 2_000);
      if (!ping.stdout.trim().includes('PONG')) {
        return { state: 'unavailable', reason: 'cmux is not reachable from Quarterdeck.' };
      }
      let capabilities: string | undefined;
      try {
        capabilities = (await this.run(['capabilities'], 2_000)).stdout.trim().slice(0, 512) || undefined;
      } catch {
        // Capabilities are optional after a successful version and ping probe.
      }
      return capabilities
        ? { state: 'available', version: version.stdout.trim().slice(0, 128), capabilities }
        : { state: 'available', version: version.stdout.trim().slice(0, 128) };
    } catch {
      return { state: 'unavailable', reason: 'cmux is down, denied, or requires different socket access.' };
    }
  }

  async focus(association: TaskAssociation): Promise<FocusTaskResult> {
    if (association.backend !== 'cmux') {
      return { status: 'unavailable', taskUid: association.taskUid, reason: 'This task is not associated with cmux.' };
    }
    const probe = await this.probe();
    if (probe.state === 'unavailable') {
      return { status: 'unavailable', taskUid: association.taskUid, reason: probe.reason };
    }

    try {
      const workspaces = await this.allWorkspaces();
      const [storedWorkspace, storedSurface] = association.target?.split(':') ?? [];
      const stored = workspaces.find(
        (workspace) => workspace.id === storedWorkspace && workspace.title === association.expectedTitle,
      );
      const matches = workspaces.filter((workspace) => workspace.title === association.expectedTitle);
      if (!stored && matches.length > 1) {
        return {
          status: 'ambiguous',
          taskUid: association.taskUid,
          reason: 'More than one cmux workspace has the exact recorded task title.',
        };
      }
      const workspace = stored ?? matches[0];
      if (!workspace) {
        return {
          status: 'unavailable',
          taskUid: association.taskUid,
          reason: 'The recorded cmux workspace is not observable in any window.',
        };
      }

      const pane = await this.paneForSurface(workspace.id, stored ? storedSurface : undefined);
      if (!pane) {
        return {
          status: 'unavailable',
          taskUid: association.taskUid,
          reason: 'The task workspace exists, but its terminal pane cannot be identified safely.',
        };
      }
      await this.run(['focus-window', '--window', workspace.windowId], 3_000);
      await this.run(['select-workspace', '--workspace', workspace.id, '--window', workspace.windowId], 3_000);
      await this.run(
        ['focus-pane', '--pane', pane, '--workspace', workspace.id, '--window', workspace.windowId],
        3_000,
      );
      return { status: 'focused', taskUid: association.taskUid };
    } catch {
      return {
        status: 'unavailable',
        taskUid: association.taskUid,
        reason: 'cmux became unavailable before the task could be focused.',
      };
    }
  }

  private async allWorkspaces(): Promise<Workspace[]> {
    const windowsRaw = parseJson((await this.run(['list-windows', '--json', '--id-format', 'uuids'], 4_000)).stdout);
    const windowItems = Array.isArray(windowsRaw)
      ? windowsRaw
      : Array.isArray(objectValue(windowsRaw)?.windows)
        ? (objectValue(windowsRaw)?.windows as unknown[])
        : [];
    const result: Workspace[] = [];
    for (const item of windowItems) {
      const windowId = objectValue(item)?.id;
      if (typeof windowId !== 'string' || !windowId) continue;
      const raw = parseJson(
        (await this.run(['workspace', 'list', '--window', windowId, '--json', '--id-format', 'uuids'], 4_000)).stdout,
      );
      const workspaces = objectValue(raw)?.workspaces;
      if (!Array.isArray(workspaces)) continue;
      for (const workspace of workspaces) {
        const value = objectValue(workspace);
        if (typeof value?.id === 'string' && typeof value.title === 'string') {
          result.push({ id: value.id, title: value.title, windowId });
        }
      }
    }
    return result;
  }

  private async paneForSurface(workspaceId: string, preferredSurface: string | undefined): Promise<string | undefined> {
    const raw = parseJson(
      (await this.run(['list-panes', '--workspace', workspaceId, '--json', '--id-format', 'uuids'], 4_000)).stdout,
    );
    const panes = objectValue(raw)?.panes;
    if (!Array.isArray(panes)) return undefined;
    const selectedCandidates: string[] = [];
    for (const pane of panes) {
      const value = objectValue(pane);
      if (typeof value?.id !== 'string') continue;
      const surfaces = Array.isArray(value.surface_ids) ? value.surface_ids.filter((item) => typeof item === 'string') : [];
      if (preferredSurface && surfaces.includes(preferredSurface)) return value.id;
      if (!preferredSurface && typeof value.selected_surface_id === 'string') selectedCandidates.push(value.id);
    }
    if (!preferredSurface && selectedCandidates.length === 1) return selectedCandidates[0];
    if (!preferredSurface && panes.length === 1) {
      const id = objectValue(panes[0])?.id;
      return typeof id === 'string' ? id : undefined;
    }
    return undefined;
  }

  private run(args: string[], timeoutMs: number) {
    if (!this.settings.executablePath) throw new Error('cmux unavailable');
    return this.runner.run({
      executable: this.settings.executablePath,
      args,
      env: this.environment,
      timeoutMs,
      maxOutputBytes: 1_048_576,
    });
  }
}
