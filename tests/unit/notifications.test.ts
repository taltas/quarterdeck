import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { scenarioSnapshot } from '../../src/fixtures/scenarios';
import { NotificationCoordinator, type NativeNotificationPayload } from '../../src/main/integration/notifications';
import { AtomicJsonStore } from '../../src/main/persistence/atomic-store';

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('NotificationCoordinator', () => {
  it('notifies only actionable edges, deduplicates across restart, and preserves privacy and focus targets', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'quarterdeck-notifications-'));
    roots.push(root);
    const store = new AtomicJsonStore(root);
    const shown: NativeNotificationPayload[] = [];
    const preferences = {
      enabled: true,
      captainInput: true,
      taskCompletion: true,
      taskFailure: true,
      longTurnCompletion: true,
      hideDetail: false,
    };
    const coordinator = new NotificationCoordinator(store, { show: (payload) => shown.push(payload) }, preferences, 'home-a');
    await coordinator.initialize();
    const fleet = structuredClone(scenarioSnapshot('one-worker').fleet);
    coordinator.reconcileFleet(fleet);
    await coordinator.flush();
    expect(shown).toHaveLength(0);

    const task = fleet.tasks[0]!;
    task.worker.detail = 'A harmless minor progress update';
    task.revision = 'minor-update';
    coordinator.reconcileFleet(fleet);
    expect(shown).toHaveLength(0);

    task.openConcerns = [
      { key: 'database', verb: 'needs-decision', audience: 'captain', summary: 'Choose the storage engine' },
    ];
    task.worker.state = 'parked';
    task.revision = 'decision-r1';
    coordinator.reconcileFleet(fleet);
    expect(shown).toHaveLength(1);
    expect(shown[0]).toMatchObject({
      title: 'Firstmate needs your input',
      body: 'Choose the storage engine',
      target: { kind: 'task', taskUid: task.taskUid },
    });

    task.revision = 'decision-r2-minor';
    coordinator.reconcileFleet(fleet);
    expect(shown).toHaveLength(1);

    task.openConcerns = [];
    task.worker.state = 'working';
    coordinator.reconcileFleet(fleet);
    task.openConcerns = [
      { key: 'database', verb: 'needs-decision', audience: 'captain', summary: 'Choose the storage engine again' },
    ];
    task.worker.state = 'parked';
    coordinator.reconcileFleet(fleet);
    expect(shown).toHaveLength(2);

    task.worker.state = 'failed';
    task.worker.detail = 'Validation failed';
    task.revision = 'failure-r1';
    coordinator.reconcileFleet(fleet);
    expect(shown.at(-1)?.title).toBe('Firstmate task failed');

    task.openConcerns = [];
    task.worker.state = 'done';
    task.queue.state = 'done';
    task.revision = 'complete-r1';
    coordinator.reconcileFleet(fleet);
    expect(shown.at(-1)?.title).toBe('Firstmate task completed');

    coordinator.updatePreferences({ ...preferences, hideDetail: true });
    coordinator.notifyLongTurnCompleted({
      sessionId: 'ses_fixture',
      messageId: 'msg_finished',
      durationMs: 61_000,
      summary: 'Private captain result',
    });
    expect(shown.at(-1)).toEqual({
      title: 'Firstmate finished a long turn',
      body: 'Open Quarterdeck to review the response.',
      target: { kind: 'conversation' },
    });
    coordinator.notifyLongTurnCompleted({
      sessionId: 'ses_fixture',
      messageId: 'msg_short',
      durationMs: 10_000,
      summary: 'Minor update',
    });
    await coordinator.flush();
    const beforeRestart = shown.length;

    const restarted = new NotificationCoordinator(store, { show: (payload) => shown.push(payload) }, preferences, 'home-a');
    await restarted.initialize();
    restarted.reconcileFleet(fleet);
    restarted.notifyLongTurnCompleted({
      sessionId: 'ses_fixture',
      messageId: 'msg_finished',
      durationMs: 61_000,
      summary: 'Private captain result',
    });
    await restarted.flush();
    expect(shown).toHaveLength(beforeRestart);

    const switchedHome = new NotificationCoordinator(
      store,
      { show: (payload) => shown.push(payload) },
      preferences,
      'home-b',
    );
    await switchedHome.initialize();
    switchedHome.reconcileFleet(fleet);
    await switchedHome.flush();
    expect(shown).toHaveLength(beforeRestart);
  });
});
