import { afterEach, describe, expect, it } from 'vitest';
import { AcceptanceWorld } from '../fixtures/acceptance-world';
import {
  FakeFleetFiles,
  FleetRefreshCoordinator,
  fleetSnapshot,
  fleetTask,
} from '../fixtures/fake-fleet';

const worlds: AcceptanceWorld[] = [];

async function world(): Promise<AcceptanceWorld> {
  const created = await AcceptanceWorld.create();
  worlds.push(created);
  return created;
}

afterEach(async () => {
  await Promise.all(worlds.splice(0).map((item) => item.cleanup()));
});

describe('fleet snapshot reconciliation', () => {
  it('discovers one task on startup and keeps two interleaved tasks independently keyed', async () => {
    const fixture = await world();
    const coordinator = new FleetRefreshCoordinator();
    const startup = coordinator.switchHome(fixture.home);
    coordinator.complete(startup, {
      ok: true,
      stdout: JSON.stringify(fleetSnapshot(fixture.home, [fleetTask('task-a')])),
    });
    expect(coordinator.normalizedTasks().map((task) => task.taskUid)).toEqual([`${fixture.home}:task-a`]);

    const taskA = fleetTask('task-a', 'paused');
    taskA.title = 'Independent task A';
    taskA.endpoint.detail = 'surface-a';
    const taskB = fleetTask('task-b', 'working');
    taskB.title = 'Independent task B';
    taskB.endpoint.detail = 'surface-b';
    const update = coordinator.requestRefresh();
    coordinator.complete(update, {
      ok: true,
      stdout: JSON.stringify(fleetSnapshot(fixture.home, [taskB, taskA], '2026-07-16T12:01:00.000Z')),
    });

    expect(coordinator.normalizedTasks()).toMatchObject([
      { taskUid: `${fixture.home}:task-b`, title: 'Independent task B', current_state: 'working', endpoint: { detail: 'surface-b' } },
      { taskUid: `${fixture.home}:task-a`, title: 'Independent task A', current_state: 'paused', endpoint: { detail: 'surface-a' } },
    ]);
  });

  it('retains keyed waiting-for-input until an authoritative snapshot resolves it', async () => {
    const fixture = await world();
    const coordinator = new FleetRefreshCoordinator();
    const waiting = fleetTask('task-a', 'parked');
    waiting.open_decisions = [{ key: 'api-shape', summary: 'Choose the API shape' }];
    const initial = coordinator.switchHome(fixture.home);
    coordinator.complete(initial, { ok: true, stdout: JSON.stringify(fleetSnapshot(fixture.home, [waiting])) });
    expect(coordinator.normalizedTasks()[0]?.open_decisions).toEqual([
      { key: 'api-shape', summary: 'Choose the API shape' },
    ]);

    const unrelated = coordinator.requestRefresh();
    coordinator.complete(unrelated, {
      ok: true,
      stdout: JSON.stringify(fleetSnapshot(fixture.home, [waiting], '2026-07-16T12:01:00.000Z')),
    });
    expect(coordinator.normalizedTasks()[0]?.open_decisions).toHaveLength(1);

    const resumed = fleetTask('task-a', 'working');
    const resolution = coordinator.requestRefresh();
    coordinator.complete(resolution, {
      ok: true,
      stdout: JSON.stringify(fleetSnapshot(fixture.home, [resumed], '2026-07-16T12:02:00.000Z')),
    });
    expect(coordinator.normalizedTasks()[0]).toMatchObject({ current_state: 'working', open_decisions: [] });
  });

  it('keeps authoritative failure distinct from an unknown endpoint state and preserves reports', async () => {
    const fixture = await world();
    const coordinator = new FleetRefreshCoordinator();
    const failed = fleetTask('task-failed', 'failed');
    failed.report = { state: 'available', path: 'data/task-failed/report.md' };
    const unknown = fleetTask('task-unknown', 'unknown');
    unknown.endpoint = { exists: false, detail: 'stored endpoint was not observable' };
    const request = coordinator.switchHome(fixture.home);
    coordinator.complete(request, {
      ok: true,
      stdout: JSON.stringify(fleetSnapshot(fixture.home, [failed, unknown])),
    });

    expect(coordinator.normalizedTasks()).toMatchObject([
      { task_id: 'task-failed', current_state: 'failed', report: { state: 'available' } },
      { task_id: 'task-unknown', current_state: 'unknown', endpoint: { exists: false } },
    ]);
  });

  it('retains last-known-good data across malformed, oversize, wrong-schema, wrong-home, and timeout results', async () => {
    const fixture = await world();
    const coordinator = new FleetRefreshCoordinator(1_000);
    const initial = coordinator.switchHome(fixture.home);
    coordinator.complete(initial, {
      ok: true,
      stdout: JSON.stringify(fleetSnapshot(fixture.home, [fleetTask('task-a')])),
    });
    const baseline = JSON.stringify(coordinator.lastGood);

    const malformed = coordinator.requestRefresh();
    coordinator.complete(malformed, { ok: true, stdout: '{not-json' });
    expect(coordinator.health).toEqual({ state: 'stale', reason: 'parse' });
    expect(JSON.stringify(coordinator.lastGood)).toBe(baseline);

    const oversize = coordinator.requestRefresh();
    coordinator.complete(oversize, { ok: true, stdout: 'x'.repeat(1_001) });
    expect(coordinator.health).toEqual({ state: 'stale', reason: 'oversize' });
    expect(JSON.stringify(coordinator.lastGood)).toBe(baseline);

    const wrongSchema = coordinator.requestRefresh();
    coordinator.complete(wrongSchema, {
      ok: true,
      stdout: JSON.stringify({ ...fleetSnapshot(fixture.home, []), schema: 'fm-fleet-snapshot.v2' }),
    });
    expect(coordinator.health).toEqual({ state: 'stale', reason: 'schema' });

    const wrongHome = coordinator.requestRefresh();
    coordinator.complete(wrongHome, {
      ok: true,
      stdout: JSON.stringify(fleetSnapshot(fixture.secondHome, [])),
    });
    expect(coordinator.health).toEqual({ state: 'stale', reason: 'home-mismatch' });

    const timedOut = coordinator.requestRefresh();
    coordinator.complete(timedOut, { ok: false, reason: 'timeout', safeMessage: 'Snapshot timed out.' });
    expect(coordinator.health).toEqual({ state: 'stale', reason: 'timeout' });
    expect(JSON.stringify(coordinator.lastGood)).toBe(baseline);
  });

  it('coalesces duplicate watcher hints, recovers dropped hints, and emits one semantic update', async () => {
    const fixture = await world();
    const coordinator = new FleetRefreshCoordinator();
    const initial = coordinator.switchHome(fixture.home);
    for (let index = 0; index < 100; index += 1) coordinator.watchDirty(`state/task-a.status:${index}`);
    const followup = coordinator.complete(initial, {
      ok: true,
      stdout: JSON.stringify(fleetSnapshot(fixture.home, [fleetTask('task-a')])),
    });
    expect(coordinator.requests).toHaveLength(2);
    expect(followup).toBe(coordinator.requests[1]);
    coordinator.complete(followup!, {
      ok: true,
      stdout: JSON.stringify(fleetSnapshot(fixture.home, [fleetTask('task-a')], '2026-07-16T12:05:00.000Z')),
    });
    expect(coordinator.appliedRevisions).toHaveLength(1);

    const periodicRecovery = coordinator.requestRefresh();
    coordinator.complete(periodicRecovery, {
      ok: true,
      stdout: JSON.stringify(fleetSnapshot(fixture.home, [fleetTask('task-b')], '2026-07-16T12:06:00.000Z')),
    });
    expect(coordinator.normalizedTasks()[0]?.task_id).toBe('task-b');
  });

  it('recovers from watcher/root errors through a full rescan and tolerates additive schema fields', async () => {
    const fixture = await world();
    const coordinator = new FleetRefreshCoordinator();
    const initial = coordinator.switchHome(fixture.home);
    coordinator.complete(initial, {
      ok: true,
      stdout: JSON.stringify(fleetSnapshot(fixture.home, [fleetTask('task-a')])),
    });

    coordinator.watchError();
    expect(coordinator.health).toEqual({ state: 'stale', reason: 'watcher-error' });
    const rescan = coordinator.requests.at(-1)!;
    const additiveSnapshot = {
      ...fleetSnapshot(fixture.home, [{ ...fleetTask('task-a'), future_task_field: true }]),
      future_top_level_field: { version: 2 },
    };
    coordinator.complete(rescan, { ok: true, stdout: JSON.stringify(additiveSnapshot) });
    expect(coordinator.health).toEqual({ state: 'fresh' });
    expect(coordinator.normalizedTasks()[0]).toMatchObject({ task_id: 'task-a', future_task_field: true });
  });

  it('discards out-of-order completion from a previous home epoch', async () => {
    const fixture = await world();
    const coordinator = new FleetRefreshCoordinator();
    const oldHomeRequest = coordinator.switchHome(fixture.home);
    const newHomeRequest = coordinator.switchHome(fixture.secondHome);
    coordinator.complete(oldHomeRequest, {
      ok: true,
      stdout: JSON.stringify(fleetSnapshot(fixture.home, [fleetTask('old-home-task')])),
    });
    expect(coordinator.lastGood).toBeUndefined();
    coordinator.complete(newHomeRequest, {
      ok: true,
      stdout: JSON.stringify(fleetSnapshot(fixture.secondHome, [fleetTask('new-home-task')])),
    });
    expect(coordinator.normalizedTasks().map((task) => task.taskUid)).toEqual([
      `${fixture.secondHome}:new-home-task`,
    ]);
  });

  it('models partial metadata/report writes and complete atomic replacements without sleeps', async () => {
    const fixture = await world();
    const files = new FakeFleetFiles(fixture.home);
    const metadata = await files.writeMetadataSegments('task-a', [
      'window=workspace-a:',
      'surface-a\nworktree=/fixture/task-a\n',
      'backend=cmux\n',
    ]);
    expect(metadata[0]).toBe('window=workspace-a:');
    expect(metadata[1]).not.toContain('backend=');
    expect(metadata[2]).toContain('backend=cmux\n');

    expect(await files.atomicMetadataReplacement('task-a', 'window=workspace-b:surface-b\nbackend=cmux\n')).toBe(
      'window=workspace-b:surface-b\nbackend=cmux\n',
    );
    const report = await files.writeReportSegments('task-a', ['# Result\n\n', 'Complete fixture report.\n']);
    expect(report).toEqual([
      { complete: false, text: '# Result\n\n' },
      { complete: true, text: '# Result\n\nComplete fixture report.\n' },
    ]);
    await expect(files.writeMetadataSegments('../outside', ['unsafe'])).rejects.toThrow('Unsafe fixture task ID');
    await expect(files.writeReportSegments('/outside', ['unsafe'])).rejects.toThrow('Unsafe fixture task ID');
  });
});
