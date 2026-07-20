import {
  type AppEvent,
  type AppSnapshot,
  type ArtifactDocument,
  type BridgeResult,
  type CommandReceipt,
  type EventSubscription,
  type FocusTaskInput,
  type FocusTaskResult,
  type InterruptInput,
  type NotificationActivation,
  type AttentionItem,
  type PublicSettings,
  type PublicSettingsPatch,
  type QuarterdeckBridge,
  type SendMessageInput,
  type TaskView,
} from '../shared/contracts';
import { reportDocuments, scenarioSnapshot, type ScenarioName } from './scenarios';

export class RendererFakeBridge implements QuarterdeckBridge {
  readonly openedUrls: string[] = [];
  readonly sentMessages: SendMessageInput[] = [];
  readonly interrupts: InterruptInput[] = [];
  private snapshot: AppSnapshot;
  private readonly listeners = new Map<string, (event: AppEvent) => void>();
  private readonly activationListeners = new Set<(target: NotificationActivation) => void>();
  private readonly pendingActivations: NotificationActivation[] = [];
  private nextSubscription = 1;
  private nextInterruptReceipt: CommandReceipt | undefined;

  constructor(scenario: ScenarioName = 'idle') {
    this.snapshot = scenarioSnapshot(scenario);
  }

  async getSnapshot(): Promise<BridgeResult<AppSnapshot>> {
    return { ok: true, value: structuredClone(this.snapshot) };
  }

  async subscribe(
    _input: { afterSeq: number },
    listener: (event: AppEvent) => void,
  ): Promise<BridgeResult<EventSubscription>> {
    const subscriptionId = `renderer-fake-${this.nextSubscription++}`;
    this.listeners.set(subscriptionId, listener);
    return { ok: true, value: { subscriptionId, replay: 'complete', liveFromSeq: this.snapshot.throughSeq + 1 } };
  }

  unsubscribe(input: { subscriptionId: string }): void {
    this.listeners.delete(input.subscriptionId);
  }

  async sendCaptainMessage(input: SendMessageInput): Promise<CommandReceipt> {
    if (this.sentMessages.some((message) => message.commandId === input.commandId)) {
      return { status: 'accepted', commandId: input.commandId };
    }
    this.sentMessages.push(structuredClone(input));
    this.snapshot.conversation.messages.push({
      messageId: `captain-${input.commandId}`,
      role: 'captain',
      status: 'sent',
      text: input.text,
      attachments: input.attachments,
      createdAt: this.snapshot.generatedAt,
    });
    this.snapshot.conversation.sessionState = 'busy';
    if (input.decisionRef) {
      const attention = this.snapshot.attention.find(
        (item) => item.taskUid === input.decisionRef?.taskUid && item.key === input.decisionRef.key,
      );
      if (attention) {
        attention.status = 'sent-awaiting-confirmation';
        this.emit('attention.changed', structuredClone(attention));
      }
    }
    this.emit('conversation.reconciled', structuredClone(this.snapshot.conversation));
    return { status: 'accepted', commandId: input.commandId };
  }

  async interruptPrimary(input: InterruptInput): Promise<CommandReceipt> {
    this.interrupts.push(structuredClone(input));
    if (this.nextInterruptReceipt) {
      const receipt = this.nextInterruptReceipt;
      this.nextInterruptReceipt = undefined;
      return structuredClone(receipt);
    }
    this.snapshot.conversation.sessionState = 'idle';
    this.emit('conversation.reconciled', structuredClone(this.snapshot.conversation));
    return { status: 'accepted', commandId: input.commandId };
  }

  async retryConnection(): Promise<BridgeResult<void>> {
    return { ok: true, value: undefined };
  }

  async readArtifact(input: { artifactId: string }): Promise<BridgeResult<ArtifactDocument>> {
    const document = reportDocuments[input.artifactId];
    return document
      ? { ok: true, value: structuredClone(document) }
      : {
          ok: false,
          error: { code: 'artifact-unavailable', message: 'This report is unavailable.', retryable: false },
        };
  }

  async updateSettings(patch: PublicSettingsPatch): Promise<BridgeResult<PublicSettings>> {
    this.snapshot.settings = {
      theme: patch.theme ?? this.snapshot.settings.theme,
      textSize: patch.textSize ?? this.snapshot.settings.textSize,
      notifications: {
        enabled: patch.notifications?.enabled ?? this.snapshot.settings.notifications.enabled,
        decisions: patch.notifications?.decisions ?? this.snapshot.settings.notifications.decisions,
        failures: patch.notifications?.failures ?? this.snapshot.settings.notifications.failures,
        artifacts: patch.notifications?.artifacts ?? this.snapshot.settings.notifications.artifacts,
        completions: patch.notifications?.completions ?? this.snapshot.settings.notifications.completions,
        hideDetail: patch.notifications?.hideDetail ?? this.snapshot.settings.notifications.hideDetail,
      },
    };
    this.emit('settings.changed', structuredClone(this.snapshot.settings));
    return { ok: true, value: structuredClone(this.snapshot.settings) };
  }

  async focusTask(input: FocusTaskInput): Promise<BridgeResult<FocusTaskResult>> {
    return {
      ok: true,
      value: { status: 'unavailable', taskUid: input.taskUid, reason: 'cmux is unavailable in renderer fixtures.' },
    };
  }

  onNotificationActivation(_listener: (target: NotificationActivation) => void): () => void {
    this.activationListeners.add(_listener);
    for (const target of this.pendingActivations.splice(0)) _listener(target);
    return () => this.activationListeners.delete(_listener);
  }

  activateNotification(target: NotificationActivation): void {
    if (this.activationListeners.size === 0) this.pendingActivations.push(structuredClone(target));
    else for (const listener of this.activationListeners) listener(structuredClone(target));
  }

  async openExternalHttps(input: { url: string; commandId: string }): Promise<CommandReceipt> {
    const url = new URL(input.url);
    if (url.protocol !== 'https:' || url.username || url.password) {
      return {
        status: 'rejected',
        commandId: input.commandId,
        error: { code: 'invalid-input', message: 'Only HTTPS links are supported.', retryable: false },
      };
    }
    this.openedUrls.push(url.toString());
    return { status: 'accepted', commandId: input.commandId };
  }

  publishTask(task: TaskView): void {
    const index = this.snapshot.fleet.tasks.findIndex((candidate) => candidate.taskUid === task.taskUid);
    if (index >= 0) this.snapshot.fleet.tasks[index] = structuredClone(task);
    else this.snapshot.fleet.tasks.push(structuredClone(task));
    this.emit('task.changed', structuredClone(task));
  }

  reconcileAttention(attention: AttentionItem[]): void {
    this.snapshot.attention = structuredClone(attention);
    this.emit('attention.reconciled', structuredClone(attention));
  }

  setInterruptReceipt(receipt: CommandReceipt): void {
    this.nextInterruptReceipt = structuredClone(receipt);
  }

  inspectSnapshot(): AppSnapshot {
    return structuredClone(this.snapshot);
  }

  private emit<T extends AppEvent['type']>(type: T, payload: Extract<AppEvent, { type: T }>['payload']): void {
    this.snapshot.throughSeq += 1;
    const event = {
      schema: 'qd.app-event.v1' as const,
      seq: this.snapshot.throughSeq,
      eventId: `renderer-fake-event-${this.snapshot.throughSeq}`,
      observedAt: this.snapshot.generatedAt,
      type,
      payload,
    } as Extract<AppEvent, { type: T }>;
    for (const listener of this.listeners.values()) listener(structuredClone(event));
  }
}

export function createRendererFakeBridge(scenario: ScenarioName = 'idle'): RendererFakeBridge {
  return new RendererFakeBridge(scenario);
}
