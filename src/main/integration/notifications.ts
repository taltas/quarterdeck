import { z } from 'zod';
import type { FleetView, NotificationActivation } from '../../shared/contracts';
import { AtomicJsonStore } from '../persistence/atomic-store';
import type { ProductionSettings } from './settings';

export type NativeNotificationPayload = { title: string; body: string; target: NotificationActivation };

export interface NativeNotificationSink {
  show(payload: NativeNotificationPayload): void;
}

const notificationStateSchema = z
  .object({
    schema: z.literal('qd.notification-state.v1'),
    scopeId: z.string(),
    baselineEstablished: z.boolean(),
    seen: z.array(z.string()),
    activeFleet: z.array(z.string()),
  })
  .strict();

type NotificationPreferences = ProductionSettings['notifications'];

export class NotificationCoordinator {
  private state: z.infer<typeof notificationStateSchema> = {
    schema: 'qd.notification-state.v1',
    scopeId: '',
    baselineEstablished: false,
    seen: [],
    activeFleet: [],
  };
  private persistence = Promise.resolve();

  constructor(
    private readonly store: AtomicJsonStore,
    private readonly sink: NativeNotificationSink,
    private preferences: NotificationPreferences,
    private readonly scopeId: string,
  ) {}

  async initialize(): Promise<void> {
    await this.store.initialize();
    try {
      const saved = await this.store.read('notification-state.v1.json', notificationStateSchema);
      this.state =
        saved?.scopeId === this.scopeId
          ? saved
          : notificationStateSchema.parse({
              schema: 'qd.notification-state.v1',
              scopeId: this.scopeId,
              baselineEstablished: false,
              seen: [],
              activeFleet: [],
            });
    } catch {
      this.state = notificationStateSchema.parse({
        schema: 'qd.notification-state.v1',
        scopeId: this.scopeId,
        baselineEstablished: false,
        seen: [],
        activeFleet: [],
      });
    }
  }

  updatePreferences(preferences: NotificationPreferences): void {
    this.preferences = preferences;
  }

  reconcileFleet(fleet: FleetView): void {
    const candidates: Array<{ key: string; enabled: boolean; payload: NativeNotificationPayload }> = [];
    for (const task of fleet.tasks) {
      for (const concern of task.openConcerns.filter((item) => item.audience === 'captain')) {
        candidates.push({
          key: `${task.taskUid}:concern:${concern.key}:${concern.verb}`,
          enabled: this.preferences.captainInput,
          payload: {
            title: 'Firstmate needs your input',
            body: this.preferences.hideDetail ? 'Open Quarterdeck to review the request.' : concern.summary,
            target: { kind: 'task', taskUid: task.taskUid },
          },
        });
      }
      if (task.worker.state === 'failed') {
        candidates.push({
          key: `${task.taskUid}:failed`,
          enabled: this.preferences.taskFailure,
          payload: {
            title: 'Firstmate task failed',
            body: this.preferences.hideDetail ? 'Open Quarterdeck for details.' : task.worker.detail ?? task.title,
            target: { kind: 'task', taskUid: task.taskUid },
          },
        });
      }
      if (task.queue.state === 'done' || task.worker.state === 'done') {
        candidates.push({
          key: `${task.taskUid}:complete`,
          enabled: this.preferences.taskCompletion,
          payload: {
            title: 'Firstmate task completed',
            body: this.preferences.hideDetail ? 'A result is ready in Quarterdeck.' : task.title,
            target: { kind: 'task', taskUid: task.taskUid },
          },
        });
      }
    }
    this.publishFleet(candidates);
  }

  notifyLongTurnCompleted(input: { sessionId: string; messageId: string; durationMs: number; summary?: string }): void {
    if (input.durationMs < 60_000) return;
    this.publishOnce([
      {
        key: `primary:${input.sessionId}:${input.messageId}:long-turn-complete`,
        enabled: this.preferences.longTurnCompletion,
        payload: {
          title: 'Firstmate finished a long turn',
          body:
            this.preferences.hideDetail || !input.summary
              ? 'Open Quarterdeck to review the response.'
              : input.summary.slice(0, 240),
          target: { kind: 'conversation' },
        },
      },
    ]);
  }

  async flush(): Promise<void> {
    await this.persistence;
  }

  private publishFleet(candidates: Array<{ key: string; enabled: boolean; payload: NativeNotificationPayload }>): void {
    const active = candidates.map((candidate) => candidate.key);
    const unseen = candidates.filter((candidate) => !this.state.activeFleet.includes(candidate.key));
    if (!this.state.baselineEstablished) {
      this.state.baselineEstablished = true;
      this.state.activeFleet = active;
      this.remember([]);
      return;
    }
    this.state.activeFleet = active;
    this.remember([]);
    if (!this.preferences.enabled) return;
    for (const candidate of unseen) {
      if (candidate.enabled) this.sink.show(candidate.payload);
    }
  }

  private publishOnce(candidates: Array<{ key: string; enabled: boolean; payload: NativeNotificationPayload }>): void {
    const unseen = candidates.filter((candidate) => !this.state.seen.includes(candidate.key));
    if (!this.state.baselineEstablished) {
      this.state.baselineEstablished = true;
      this.remember(candidates.map((candidate) => candidate.key));
      return;
    }
    if (unseen.length === 0) return;
    this.remember(unseen.map((candidate) => candidate.key));
    if (!this.preferences.enabled) return;
    for (const candidate of unseen) {
      if (candidate.enabled) this.sink.show(candidate.payload);
    }
  }

  private remember(keys: string[]): void {
    this.state.seen = [...new Set([...this.state.seen, ...keys])].slice(-2_000);
    const snapshot = structuredClone(this.state);
    this.persistence = this.persistence.then(() =>
      this.store.write('notification-state.v1.json', snapshot, notificationStateSchema),
    );
  }
}
