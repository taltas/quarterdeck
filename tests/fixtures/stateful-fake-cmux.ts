export type FakeCmuxSurface = {
  id: string;
  fresh: boolean;
  selected: boolean;
  pendingInput: string;
  screen: string[];
  swallowNextEnter: boolean;
};

export type FakeCmuxWorkspace = {
  id: string;
  title: string;
  cwd: string;
  surfaces: FakeCmuxSurface[];
};

export type FakeCmuxWindow = { id: string; workspaces: FakeCmuxWorkspace[] };

export type FakeCmuxState = {
  version: string;
  appRunning: boolean;
  socketMode: 'off' | 'cmuxOnly' | 'automation' | 'password' | 'allowAll';
  expectedPassword?: string;
  currentWindowId: string;
  windows: FakeCmuxWindow[];
};

export type FakeCmuxResult = { code: number; stdout: string; stderr: string };

type SafeLedgerEntry = {
  operation: string;
  workspace?: string;
  surface?: string;
  literalBytes?: number;
  passwordPresent: boolean;
};

export type CmuxResolution =
  | { state: 'resolved'; windowId: string; workspaceId: string; surfaceId: string; recovered: boolean }
  | { state: 'missing' | 'ambiguous' | 'unavailable'; reason: string };

function ok(stdout = ''): FakeCmuxResult {
  return { code: 0, stdout, stderr: '' };
}

function failure(stderr: string): FakeCmuxResult {
  return { code: 1, stdout: '', stderr };
}

export class StatefulFakeCmux {
  readonly ledger: SafeLedgerEntry[] = [];
  focused: { workspaceId: string; surfaceId: string } | undefined;

  constructor(readonly state: FakeCmuxState) {}

  execute(argv: string[], environment: NodeJS.ProcessEnv = {}): FakeCmuxResult {
    const operation = argv[0] ?? '';
    if (operation === 'version' && argv.length === 1) return ok(`${this.state.version}\n`);

    const availability = this.availability(environment);
    if (operation === 'ping') return availability;
    if (availability.code !== 0) return availability;
    if (environment.CMUX_QUIET !== '1') return failure('fixture_contract_error: CMUX_QUIET must be set');

    if (operation === 'list-windows' && this.matchesSuffix(argv, ['--json', '--id-format', 'uuids'])) {
      this.record(operation, environment);
      return ok(JSON.stringify(this.state.windows.map((window) => ({ id: window.id }))));
    }

    if (operation === 'workspace' && argv[1] === 'list') return this.listWorkspaces(argv, environment);
    if (operation === 'list-panes') return this.listPanes(argv, environment);
    if (operation === 'new-workspace') return this.newWorkspace(argv, environment);
    if (operation === 'send') return this.sendLiteral(argv, environment);
    if (operation === 'send-key') return this.sendKey(argv, environment);
    if (operation === 'read-screen') return this.readScreen(argv, environment);
    if (operation === 'close-workspace') return this.closeWorkspace(argv, environment);
    return failure(`fixture_contract_error: unsupported cmux argv (${operation || 'empty'})`);
  }

  resolve(expectedTitle: string, storedWorkspaceId: string, storedSurfaceId: string): CmuxResolution {
    if (!this.state.appRunning || this.state.socketMode === 'off' || this.state.socketMode === 'cmuxOnly') {
      return { state: 'unavailable', reason: 'cmux automation is unavailable' };
    }

    for (const window of this.state.windows) {
      const stored = window.workspaces.find((workspace) => workspace.id === storedWorkspaceId);
      if (stored) {
        if (stored.title !== expectedTitle) return { state: 'missing', reason: 'stored workspace title does not match' };
        if (!stored.surfaces.some((surface) => surface.id === storedSurfaceId)) {
          return { state: 'missing', reason: 'stored surface is stale' };
        }
        return {
          state: 'resolved',
          windowId: window.id,
          workspaceId: stored.id,
          surfaceId: storedSurfaceId,
          recovered: false,
        };
      }
    }

    const matches = this.state.windows.flatMap((window) =>
      window.workspaces.filter((workspace) => workspace.title === expectedTitle).map((workspace) => ({ window, workspace })),
    );
    if (matches.length === 0) return { state: 'missing', reason: 'no exact title match in any window' };
    if (matches.length > 1) return { state: 'ambiguous', reason: 'multiple exact title matches' };
    const match = matches[0]!;
    const surface = match.workspace.surfaces.find((candidate) => candidate.selected) ?? match.workspace.surfaces[0];
    if (!surface) return { state: 'missing', reason: 'matching workspace has no surface' };
    return {
      state: 'resolved',
      windowId: match.window.id,
      workspaceId: match.workspace.id,
      surfaceId: surface.id,
      recovered: true,
    };
  }

  focusTarget(workspaceId: string, surfaceId: string): FakeCmuxResult {
    const target = this.findSurface(workspaceId, surfaceId);
    if (!target) return failure('fixture_target_missing');
    this.focused = { workspaceId, surfaceId };
    return ok();
  }

  rotateIdentifiers(windowId: string, workspaceId: string, nextWorkspaceId: string, nextSurfaceId: string): void {
    const window = this.state.windows.find((candidate) => candidate.id === windowId);
    const workspace = window?.workspaces.find((candidate) => candidate.id === workspaceId);
    if (!workspace) throw new Error('Cannot rotate an unknown fixture workspace');
    workspace.id = nextWorkspaceId;
    const selected = workspace.surfaces.find((surface) => surface.selected) ?? workspace.surfaces[0];
    if (selected) selected.id = nextSurfaceId;
  }

  private availability(environment: NodeJS.ProcessEnv): FakeCmuxResult {
    if (!this.state.appRunning) return failure('cmux_unavailable: application is not running');
    if (this.state.socketMode === 'off') return failure('cmux_socket_down: automation socket is disabled');
    if (this.state.socketMode === 'cmuxOnly') return failure('cmux_denied: automation clients are not allowed');
    if (
      this.state.socketMode === 'password' &&
      (!this.state.expectedPassword || environment.CMUX_SOCKET_PASSWORD !== this.state.expectedPassword)
    ) {
      return failure('cmux_unauthenticated: invalid socket password');
    }
    return ok('PONG\n');
  }

  private listWorkspaces(argv: string[], environment: NodeJS.ProcessEnv): FakeCmuxResult {
    if (!argv.includes('--json') || !argv.includes('--id-format') || argv[argv.indexOf('--id-format') + 1] !== 'uuids') {
      return failure('fixture_contract_error: workspace list requires JSON UUID output');
    }
    const requestedWindow = this.option(argv, '--window') ?? this.state.currentWindowId;
    const window = this.state.windows.find((candidate) => candidate.id === requestedWindow);
    if (!window) return failure('fixture_window_missing');
    this.record('workspace list', environment);
    return ok(JSON.stringify({ workspaces: window.workspaces.map(({ id, title }) => ({ id, title })) }));
  }

  private listPanes(argv: string[], environment: NodeJS.ProcessEnv): FakeCmuxResult {
    const workspace = this.findWorkspace(this.option(argv, '--workspace'));
    if (!workspace) return failure('fixture_workspace_missing');
    this.record('list-panes', environment, workspace.id);
    return ok(
      JSON.stringify({
        panes: [
          {
            selected_surface_id: workspace.surfaces.find((surface) => surface.selected)?.id,
            surface_ids: workspace.surfaces.map((surface) => surface.id),
          },
        ],
      }),
    );
  }

  private newWorkspace(argv: string[], environment: NodeJS.ProcessEnv): FakeCmuxResult {
    const title = this.option(argv, '--name');
    const cwd = this.option(argv, '--cwd');
    if (!title || !cwd || this.option(argv, '--focus') !== 'false') return failure('fixture_contract_error: invalid create options');
    const window = this.state.windows.find((candidate) => candidate.id === this.state.currentWindowId);
    if (!window) return failure('fixture_window_missing');
    const serial = window.workspaces.length + 1;
    const workspace: FakeCmuxWorkspace = {
      id: `workspace-created-${serial}`,
      title,
      cwd,
      surfaces: [
        {
          id: `surface-created-${serial}`,
          fresh: true,
          selected: true,
          pendingInput: '',
          screen: [],
          swallowNextEnter: false,
        },
      ],
    };
    window.workspaces.push(workspace);
    this.record('new-workspace', environment, workspace.id);
    return ok(JSON.stringify({ id: workspace.id }));
  }

  private sendLiteral(argv: string[], environment: NodeJS.ProcessEnv): FakeCmuxResult {
    const workspaceId = this.option(argv, '--workspace');
    const surfaceId = this.option(argv, '--surface');
    const separator = argv.indexOf('--');
    if (!workspaceId || !surfaceId || separator < 0 || separator !== argv.length - 2) {
      return failure('fixture_contract_error: literal input must follow --');
    }
    const target = this.findSurface(workspaceId, surfaceId);
    if (!target) return failure('fixture_target_missing');
    const literal = argv[separator + 1]!;
    target.pendingInput += literal;
    target.fresh = false;
    this.record('send', environment, workspaceId, surfaceId, Buffer.byteLength(literal));
    return ok();
  }

  private sendKey(argv: string[], environment: NodeJS.ProcessEnv): FakeCmuxResult {
    const workspaceId = this.option(argv, '--workspace');
    const surfaceId = this.option(argv, '--surface');
    const key = argv.at(-1);
    if (!workspaceId || !surfaceId || !key || !['enter', 'escape', 'ctrl-c'].includes(key)) {
      return failure('fixture_contract_error: unsupported key');
    }
    const target = this.findSurface(workspaceId, surfaceId);
    if (!target) return failure('fixture_target_missing');
    if (key === 'enter') {
      if (target.swallowNextEnter) target.swallowNextEnter = false;
      else if (target.pendingInput) {
        target.screen.push(target.pendingInput);
        target.pendingInput = '';
      }
    }
    if (key === 'escape' || key === 'ctrl-c') target.pendingInput = '';
    this.record(`send-key ${key}`, environment, workspaceId, surfaceId);
    return ok();
  }

  private readScreen(argv: string[], environment: NodeJS.ProcessEnv): FakeCmuxResult {
    const workspaceId = this.option(argv, '--workspace');
    const surfaceId = this.option(argv, '--surface');
    const target = workspaceId && surfaceId ? this.findSurface(workspaceId, surfaceId) : undefined;
    if (!target) return failure('fixture_target_missing');
    this.record('read-screen', environment, workspaceId, surfaceId);
    if (target.fresh) return failure('internal_error: Failed to read terminal text');
    return ok(JSON.stringify({ text: target.screen.join('\n') }));
  }

  private closeWorkspace(argv: string[], environment: NodeJS.ProcessEnv): FakeCmuxResult {
    const workspaceId = this.option(argv, '--workspace');
    const owner = this.state.windows.find((window) => window.workspaces.some((workspace) => workspace.id === workspaceId));
    if (!owner || !workspaceId) return failure('fixture_workspace_missing');
    this.record('close-workspace', environment, workspaceId);
    if (owner.workspaces.length > 1) owner.workspaces = owner.workspaces.filter((workspace) => workspace.id !== workspaceId);
    return ok();
  }

  private findWorkspace(workspaceId: string | undefined): FakeCmuxWorkspace | undefined {
    if (!workspaceId) return undefined;
    return this.state.windows.flatMap((window) => window.workspaces).find((workspace) => workspace.id === workspaceId);
  }

  private findSurface(workspaceId: string, surfaceId: string): FakeCmuxSurface | undefined {
    return this.findWorkspace(workspaceId)?.surfaces.find((surface) => surface.id === surfaceId);
  }

  private record(
    operation: string,
    environment: NodeJS.ProcessEnv,
    workspace?: string,
    surface?: string,
    literalBytes?: number,
  ): void {
    this.ledger.push({
      operation,
      ...(workspace ? { workspace } : {}),
      ...(surface ? { surface } : {}),
      ...(literalBytes === undefined ? {} : { literalBytes }),
      passwordPresent: Boolean(environment.CMUX_SOCKET_PASSWORD),
    });
  }

  private option(argv: string[], name: string): string | undefined {
    const index = argv.indexOf(name);
    return index >= 0 ? argv[index + 1] : undefined;
  }

  private matchesSuffix(argv: string[], suffix: string[]): boolean {
    return suffix.every((value, index) => argv[argv.length - suffix.length + index] === value);
  }
}

export function cmuxFixtureState(): FakeCmuxState {
  return {
    version: 'cmux 0.64.19 (99) [fixture]',
    appRunning: true,
    socketMode: 'allowAll',
    currentWindowId: 'window-a',
    windows: [
      {
        id: 'window-a',
        workspaces: [
          {
            id: 'workspace-a',
            title: 'Firstmate fixture-home task-a',
            cwd: '/fixture/task-a',
            surfaces: [
              {
                id: 'surface-a',
                fresh: false,
                selected: true,
                pendingInput: '',
                screen: ['fixture prompt'],
                swallowNextEnter: false,
              },
            ],
          },
        ],
      },
      {
        id: 'window-b',
        workspaces: [
          {
            id: 'workspace-b',
            title: 'Firstmate fixture-home task-b',
            cwd: '/fixture/task-b',
            surfaces: [
              {
                id: 'surface-b',
                fresh: true,
                selected: true,
                pendingInput: '',
                screen: [],
                swallowNextEnter: false,
              },
            ],
          },
        ],
      },
    ],
  };
}
