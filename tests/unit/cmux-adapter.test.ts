import { describe, expect, it } from 'vitest';
import { CmuxAdapter } from '../../src/main/integration/cmux-adapter';
import type { CommandRequest, CommandResult, CommandRunner } from '../../src/main/integration/command';
import type { TaskAssociation } from '../../src/main/integration/fleet-snapshot-source';

const association: TaskAssociation = {
  taskUid: 'home:task-a',
  taskId: 'task-a',
  backend: 'cmux',
  target: 'stale-workspace:stale-surface',
  expectedTitle: 'fm-firstmate-deadbeef-task-a',
  reportPath: null,
};

class FakeCmuxRunner implements CommandRunner {
  readonly requests: CommandRequest[] = [];

  constructor(private readonly duplicate = false, private readonly unavailable = false) {}

  async run(request: CommandRequest): Promise<CommandResult> {
    this.requests.push(request);
    const command = request.args.join(' ');
    if (command === 'version') return this.ok('cmux 0.64.19 (99) [fixture]\n');
    if (command === 'ping') {
      if (this.unavailable) throw new Error('access denied password required');
      return this.ok('PONG\n');
    }
    if (command === 'capabilities') return this.ok('protocol=cmux-socket version=2 access_mode=automation\n');
    if (command === 'list-windows --json --id-format uuids') {
      return this.ok(JSON.stringify([{ id: 'window-1' }, { id: 'window-2' }]));
    }
    if (command === 'workspace list --window window-1 --json --id-format uuids') {
      return this.ok(
        JSON.stringify({
          workspaces: this.duplicate
            ? [{ id: 'duplicate-workspace', title: association.expectedTitle }]
            : [{ id: 'unrelated', title: 'captain workspace' }],
        }),
      );
    }
    if (command === 'workspace list --window window-2 --json --id-format uuids') {
      return this.ok(JSON.stringify({ workspaces: [{ id: 'fresh-workspace', title: association.expectedTitle }] }));
    }
    if (command === 'list-panes --workspace fresh-workspace --json --id-format uuids') {
      return this.ok(
        JSON.stringify({ panes: [{ id: 'pane-1', selected_surface_id: 'fresh-surface', surface_ids: ['fresh-surface'] }] }),
      );
    }
    if (
      command === 'focus-window --window window-2' ||
      command === 'select-workspace --workspace fresh-workspace --window window-2' ||
      command === 'focus-pane --pane pane-1 --workspace fresh-workspace --window window-2'
    ) {
      return this.ok('OK\n');
    }
    throw new Error(`Unexpected cmux argv: ${command}`);
  }

  private ok(stdout: string): CommandResult {
    return { stdout, stderr: '', exitCode: 0 };
  }
}

function adapter(runner: CommandRunner, environment: NodeJS.ProcessEnv = {}): CmuxAdapter {
  return new CmuxAdapter(
    { integration: 'enabled', executablePath: '/fixture/bin/cmux', useAmbientPassword: true },
    { runner, environment },
  );
}

describe('CmuxAdapter', () => {
  it('recovers a stale association by exact title across every window and focuses only that pane', async () => {
    const runner = new FakeCmuxRunner();
    const cmux = adapter(runner, {
      PATH: '/fixture/bin',
      CMUX_SOCKET_PASSWORD: 'fixture-password-canary',
      OPENAI_API_KEY: 'provider-secret-must-not-cross',
    });
    await expect(cmux.focus(association)).resolves.toEqual({ status: 'focused', taskUid: association.taskUid });
    expect(runner.requests.map((request) => request.args.join(' '))).toContain(
      'workspace list --window window-2 --json --id-format uuids',
    );
    expect(runner.requests.map((request) => request.args.join(' '))).toContain(
      'focus-pane --pane pane-1 --workspace fresh-workspace --window window-2',
    );
    for (const request of runner.requests) {
      expect(request.args.join(' ')).not.toContain('fixture-password-canary');
      expect(request.env.CMUX_SOCKET_PASSWORD).toBe('fixture-password-canary');
      expect(request.env.OPENAI_API_KEY).toBeUndefined();
    }
  });

  it('returns explicit ambiguity without focusing when exact titles collide', async () => {
    const runner = new FakeCmuxRunner(true);
    const result = await adapter(runner).focus(association);
    expect(result.status).toBe('ambiguous');
    expect(runner.requests.some((request) => request.args[0]?.startsWith('focus'))).toBe(false);
  });

  it('keeps cmux denial or password-gated failure isolated as unavailable', async () => {
    const runner = new FakeCmuxRunner(false, true);
    const result = await adapter(runner).focus(association);
    expect(result).toMatchObject({ status: 'unavailable', taskUid: association.taskUid });
  });
});
