import { describe, expect, it } from 'vitest';
import { scenarioSnapshot } from '../../src/fixtures/scenarios';
import { filterCompletedTasks } from '../../src/main/integration/production-quarterdeck-service';
import type { TaskView } from '../../src/shared/contracts';

describe('completed task visibility', () => {
  it('distinguishes hidden, recent, and all, including worker-done results awaiting queue closure', () => {
    const base = scenarioSnapshot('one-worker').fleet.tasks[0]!;
    const active = structuredClone(base);
    active.taskUid = 'home:active';
    active.revision = 'active';
    const workerDone = structuredClone(base);
    workerDone.taskUid = 'home:worker-done';
    workerDone.worker.state = 'done';
    workerDone.queue.state = 'in-flight';
    workerDone.revision = 'worker-done';
    const completed: TaskView[] = Array.from({ length: 12 }, (_, index) => {
      const task = structuredClone(base);
      task.taskUid = `home:completed-${index}`;
      task.queue.state = 'done';
      task.worker.state = 'done';
      task.worker.observedAt = new Date(Date.parse('2026-07-16T12:00:00.000Z') + index * 1_000).toISOString();
      task.revision = `completed-${index}`;
      return task;
    });
    const fleet = { sourceGeneratedAt: '2026-07-16T12:01:00.000Z', tasks: [active, workerDone, ...completed] };

    expect(filterCompletedTasks(fleet, 'hidden').tasks.map((task) => task.taskUid)).toEqual(['home:active']);
    expect(filterCompletedTasks(fleet, 'recent').tasks).toHaveLength(11);
    expect(filterCompletedTasks(fleet, 'recent').tasks.some((task) => task.taskUid === workerDone.taskUid)).toBe(true);
    expect(filterCompletedTasks(fleet, 'all').tasks).toHaveLength(14);
  });
});
