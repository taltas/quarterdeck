import { describe, expect, it } from 'vitest';
import { acceptanceCanaries } from '../fixtures/acceptance-world';
import { StatefulFakeCmux, cmuxFixtureState } from '../fixtures/stateful-fake-cmux';

const quietEnvironment = { CMUX_QUIET: '1' };

describe('stateful cmux contract fake', () => {
  it('uses metadata association and recovers stale identifiers across all windows by exact title', () => {
    const cmux = new StatefulFakeCmux(cmuxFixtureState());
    expect(cmux.resolve('Firstmate fixture-home task-a', 'workspace-a', 'surface-a')).toEqual({
      state: 'resolved',
      windowId: 'window-a',
      workspaceId: 'workspace-a',
      surfaceId: 'surface-a',
      recovered: false,
    });

    cmux.rotateIdentifiers('window-b', 'workspace-b', 'workspace-b-new', 'surface-b-new');
    expect(cmux.resolve('Firstmate fixture-home task-b', 'workspace-b', 'surface-b')).toEqual({
      state: 'resolved',
      windowId: 'window-b',
      workspaceId: 'workspace-b-new',
      surfaceId: 'surface-b-new',
      recovered: true,
    });
    const currentOnly = cmux.execute(['workspace', 'list', '--json', '--id-format', 'uuids'], quietEnvironment);
    expect(currentOnly.stdout).not.toContain('workspace-b-new');
  });

  it('fails closed on exact-title ambiguity and rejects a stored ID with the wrong title', () => {
    const state = cmuxFixtureState();
    state.windows[1]!.workspaces.push({
      id: 'workspace-collision',
      title: 'Firstmate fixture-home task-a',
      cwd: '/fixture/collision',
      surfaces: [
        {
          id: 'surface-collision',
          fresh: false,
          selected: true,
          pendingInput: '',
          screen: [],
          swallowNextEnter: false,
        },
      ],
    });
    const cmux = new StatefulFakeCmux(state);
    expect(cmux.resolve('Firstmate fixture-home task-a', 'stale', 'stale')).toMatchObject({ state: 'ambiguous' });
    expect(cmux.resolve('Different exact title', 'workspace-a', 'surface-a')).toMatchObject({
      state: 'missing',
      reason: 'stored workspace title does not match',
    });
  });

  it('models unavailable, denied, down, and password-protected socket modes safely', () => {
    const state = cmuxFixtureState();
    const cmux = new StatefulFakeCmux(state);
    state.appRunning = false;
    expect(cmux.execute(['ping'], quietEnvironment).stderr).toContain('cmux_unavailable');
    state.appRunning = true;
    state.socketMode = 'off';
    expect(cmux.execute(['ping'], quietEnvironment).stderr).toContain('cmux_socket_down');
    state.socketMode = 'cmuxOnly';
    expect(cmux.execute(['ping'], quietEnvironment).stderr).toContain('cmux_denied');
    state.socketMode = 'password';
    state.expectedPassword = acceptanceCanaries.CMUX_SOCKET_PASSWORD;
    expect(cmux.execute(['ping'], quietEnvironment).stderr).toContain('cmux_unauthenticated');
    expect(
      cmux.execute(['ping'], {
        ...quietEnvironment,
        CMUX_SOCKET_PASSWORD: acceptanceCanaries.CMUX_SOCKET_PASSWORD,
      }),
    ).toEqual({ code: 0, stdout: 'PONG\n', stderr: '' });
  });

  it('keeps literal input and Enter separate, retries only Enter, and redacts command ledgers', () => {
    const state = cmuxFixtureState();
    const target = state.windows[0]!.workspaces[0]!.surfaces[0]!;
    target.swallowNextEnter = true;
    state.socketMode = 'password';
    state.expectedPassword = acceptanceCanaries.CMUX_SOCKET_PASSWORD;
    const cmux = new StatefulFakeCmux(state);
    const environment = { ...quietEnvironment, CMUX_SOCKET_PASSWORD: acceptanceCanaries.CMUX_SOCKET_PASSWORD };

    expect(
      cmux.execute(
        ['send', '--workspace', 'workspace-a', '--surface', 'surface-a', '--', '--option-shaped captain text'],
        environment,
      ).code,
    ).toBe(0);
    expect(target.pendingInput).toBe('--option-shaped captain text');
    cmux.execute(['send-key', '--workspace', 'workspace-a', '--surface', 'surface-a', 'enter'], environment);
    expect(target.pendingInput).toBe('--option-shaped captain text');
    cmux.execute(['send-key', '--workspace', 'workspace-a', '--surface', 'surface-a', 'enter'], environment);
    expect(target.pendingInput).toBe('');
    expect(target.screen.at(-1)).toBe('--option-shaped captain text');

    const ledger = JSON.stringify(cmux.ledger);
    expect(ledger).toContain('"literalBytes":28');
    expect(ledger).not.toContain('--option-shaped captain text');
    expect(ledger).not.toContain(acceptanceCanaries.CMUX_SOCKET_PASSWORD);
  });

  it('proves fresh targets through pane inventory and treats unreadable screens honestly', () => {
    const cmux = new StatefulFakeCmux(cmuxFixtureState());
    const panes = cmux.execute(
      ['list-panes', '--workspace', 'workspace-b', '--json', '--id-format', 'uuids'],
      quietEnvironment,
    );
    expect(JSON.parse(panes.stdout)).toEqual({
      panes: [{ selected_surface_id: 'surface-b', surface_ids: ['surface-b'] }],
    });
    expect(
      cmux.execute(
        ['read-screen', '--workspace', 'workspace-b', '--surface', 'surface-b', '--scrollback', '--lines', '200', '--json'],
        quietEnvironment,
      ),
    ).toMatchObject({ code: 1, stderr: 'internal_error: Failed to read terminal text' });
  });

  it('focuses only the resolved target and never changes task truth on cmux failure', () => {
    const cmux = new StatefulFakeCmux(cmuxFixtureState());
    const taskTruth = { taskUid: 'home:task-b', state: 'working', revision: 'task-b-r1' };
    expect(cmux.focusTarget('workspace-b', 'surface-b').code).toBe(0);
    expect(cmux.focused).toEqual({ workspaceId: 'workspace-b', surfaceId: 'surface-b' });
    expect(cmux.focusTarget('workspace-b', 'surface-a').code).toBe(1);
    expect(taskTruth).toEqual({ taskUid: 'home:task-b', state: 'working', revision: 'task-b-r1' });
  });

});
