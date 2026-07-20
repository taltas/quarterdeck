import { z } from 'zod';
import {
  appEventSchema,
  appSnapshotSchema,
  artifactDocumentSchema,
  attentionItemSchema,
  commandReceiptSchema,
  conversationViewSchema,
  fleetViewSchema,
  publicSettingsSchema,
  type AppEvent,
  type AppSnapshot,
  type ArtifactDocument,
  type BridgeResult,
  type CommandReceipt,
  type EventSubscription,
  type FocusTaskInput,
  type FocusTaskResult,
  type InterruptInput,
  type PublicSettings,
  type PublicSettingsPatch,
  type SendMessageInput,
  type TaskView,
} from '../../shared/contracts';
import type { Clock } from '../../shared/adapters';
import {
  completeTask,
  createAuthTask,
  reportDocuments,
  scenarioSnapshot,
  type ScenarioName,
} from '../../fixtures/scenarios';
import { AtomicJsonStore } from '../persistence/atomic-store';

const conversationStateSchema = z
  .object({
    conversation: conversationViewSchema,
    handledCommandIds: z.array(z.string()),
  })
  .strict();

const workflowSchema = z
  .object({
    commandId: z.string(),
    step: z.number().int().min(0).max(5),
  })
  .strict();

const fleetStateSchema = z
  .object({
    fleet: fleetViewSchema,
    attention: z.array(attentionItemSchema),
    artifacts: z.record(z.string(), artifactDocumentSchema),
    workflow: workflowSchema.optional(),
  })
  .strict();

const cursorStateSchema = z
  .object({
    seq: z.number().int().nonnegative(),
    revision: z.number().int().positive(),
  })
  .strict();

type ConversationState = z.infer<typeof conversationStateSchema>;
type FleetState = z.infer<typeof fleetStateSchema>;
type CursorState = z.infer<typeof cursorStateSchema>;
type Subscriber = (event: AppEvent) => void;

export class FakeQuarterdeckService {
  private conversationState!: ConversationState;
  private fleetState!: FleetState;
  private settings!: PublicSettings;
  private cursor!: CursorState;
  private connection!: AppSnapshot['connection'];
  private diagnosticsHealth!: AppSnapshot['diagnostics']['health'];
  private readonly subscribers = new Map<string, Subscriber>();
  private readonly eventBuffer: AppEvent[] = [];
  private readonly cancelTimers = new Set<() => void>();
  private persistence: Promise<void> = Promise.resolve();
  private subscriptionCounter = 0;
  private disposed = false;

  constructor(
    private readonly store: AtomicJsonStore,
    private readonly clock: Clock,
    private readonly initialScenario: ScenarioName = 'idle',
  ) {}

  async initialize(): Promise<void> {
    await this.store.initialize();
    const initialSnapshot = scenarioSnapshot(this.initialScenario);
    this.connection = initialSnapshot.connection;
    this.diagnosticsHealth = initialSnapshot.diagnostics.health;
    const [conversationState, fleetState, settings, cursor] = await Promise.all([
      this.store.read('conversation.v1.json', conversationStateSchema),
      this.store.read('fleet.v1.json', fleetStateSchema),
      this.store.read('settings.v1.json', publicSettingsSchema),
      this.store.read('event-cursor.v1.json', cursorStateSchema),
    ]);

    if (conversationState && fleetState && settings && cursor) {
      this.conversationState = conversationState;
      this.fleetState = fleetState;
      this.settings = settings;
      this.cursor = cursor;
    } else {
      const snapshot = initialSnapshot;
      this.conversationState = { conversation: snapshot.conversation, handledCommandIds: [] };
      this.fleetState = {
        fleet: snapshot.fleet,
        attention: snapshot.attention,
        artifacts: structuredClone(reportDocuments),
      };
      this.settings = snapshot.settings;
      this.cursor = { seq: snapshot.throughSeq, revision: 1 };
      await this.persistAll();
    }

    if (this.fleetState.workflow) this.scheduleNextWorkflowStep();
  }

  getSnapshot(): BridgeResult<AppSnapshot> {
    const generatedAt = this.clock.now().toISOString();
    const snapshot = appSnapshotSchema.parse({
      schema: 'qd.app-snapshot.v1',
      revision: `fake-r${this.cursor.revision}`,
      throughSeq: this.cursor.seq,
      generatedAt,
      connection: this.connection,
      conversation: this.conversationState.conversation,
      fleet: this.fleetState.fleet,
      attention: this.fleetState.attention,
      settings: this.settings,
      diagnostics: {
        mode: 'fake',
        health: this.diagnosticsHealth,
        adapter: 'deterministic-fake',
        lastEventSeq: this.cursor.seq,
        stateFileCount: 4,
        capabilities: ['structured-send', 'structured-events', 'structured-interrupt', 'conversation-resume'],
      },
    });
    return { ok: true, value: snapshot };
  }

  subscribe(afterSeq: number, listener: Subscriber): BridgeResult<EventSubscription> {
    const oldest = this.eventBuffer[0]?.seq ?? this.cursor.seq;
    if (afterSeq > this.cursor.seq || (this.eventBuffer.length > 0 && afterSeq < oldest - 1)) {
      return { ok: true, value: { replay: 'resync-required', oldestAvailableSeq: oldest } };
    }

    const subscriptionId = `subscription-${++this.subscriptionCounter}`;
    this.subscribers.set(subscriptionId, listener);
    for (const event of this.eventBuffer) {
      if (event.seq > afterSeq) listener(event);
    }
    return {
      ok: true,
      value: { subscriptionId, replay: 'complete', liveFromSeq: this.cursor.seq + 1 },
    };
  }

  unsubscribe(subscriptionId: string): void {
    this.subscribers.delete(subscriptionId);
  }

  async sendCaptainMessage(input: SendMessageInput): Promise<CommandReceipt> {
    if (this.connection.state !== 'ready') {
      return {
        status: 'rejected',
        commandId: input.commandId,
        error: { code: 'disconnected', message: 'Firstmate is disconnected.', retryable: true },
      };
    }
    if (this.conversationState.handledCommandIds.includes(input.commandId)) {
      return { status: 'accepted', commandId: input.commandId };
    }

    this.conversationState.handledCommandIds.push(input.commandId);
    const now = this.clock.now().toISOString();
    this.conversationState.conversation.messages.push({
      messageId: `captain-${input.commandId}`,
      role: 'captain',
      status: 'sent',
      text: input.text,
      attachments: input.attachments,
      createdAt: now,
    });

    if (input.decisionRef) {
      this.applyDecisionReply(input.decisionRef.taskUid, input.decisionRef.key);
    } else {
      this.conversationState.conversation.sessionState = 'busy';
      this.conversationState.conversation.messages.push({
        messageId: `firstmate-${input.commandId}-opening`,
        role: 'firstmate',
        status: 'streaming',
        text: '',
        createdAt: now,
      });
      this.fleetState.workflow = { commandId: input.commandId, step: 0 };
      this.scheduleNextWorkflowStep();
    }

    this.bumpRevision();
    this.emit('conversation.reconciled', structuredClone(this.conversationState.conversation));
    const receipt = commandReceiptSchema.parse({ status: 'accepted', commandId: input.commandId });
    this.emit('command.result', receipt);
    await this.queuePersist();
    return receipt;
  }

  async interruptPrimary(input: InterruptInput): Promise<CommandReceipt> {
    if (this.connection.state !== 'ready') {
      return {
        status: 'rejected',
        commandId: input.commandId,
        error: { code: 'disconnected', message: 'Firstmate is disconnected.', retryable: true },
      };
    }
    if (this.conversationState.handledCommandIds.includes(input.commandId)) {
      return { status: 'accepted', commandId: input.commandId };
    }
    if (this.conversationState.conversation.sessionState !== 'busy') {
      return {
        status: 'rejected',
        commandId: input.commandId,
        error: { code: 'unsupported', message: 'Firstmate is not currently working.', retryable: false },
      };
    }

    this.conversationState.handledCommandIds.push(input.commandId);
    this.cancelScheduledTimers();
    this.fleetState.workflow = undefined;
    this.conversationState.conversation.sessionState = 'idle';
    const liveMessage = [...this.conversationState.conversation.messages]
      .reverse()
      .find((message) => message.role === 'firstmate' && message.status === 'streaming');
    if (liveMessage) {
      liveMessage.status = 'aborted';
      liveMessage.text = liveMessage.text || 'The response was interrupted before completion.';
      this.emit('message.changed', structuredClone(liveMessage));
    }
    this.bumpRevision();
    this.emit('conversation.reconciled', structuredClone(this.conversationState.conversation));
    const receipt: CommandReceipt = { status: 'accepted', commandId: input.commandId };
    this.emit('command.result', receipt);
    await this.queuePersist();
    return receipt;
  }

  async retryConnection(): Promise<BridgeResult<void>> {
    if (this.connection.state === 'disconnected') {
      this.connection = { state: 'ready', homeLabel: 'Demo workspace', ownership: 'owned' };
      this.emit('connection.changed', structuredClone(this.connection));
    }
    return { ok: true, value: undefined };
  }

  readArtifact(artifactId: string): BridgeResult<ArtifactDocument> {
    const document = this.fleetState.artifacts[artifactId];
    if (!document) {
      return {
        ok: false,
        error: { code: 'artifact-unavailable', message: 'This report is no longer available.', retryable: true },
      };
    }
    return { ok: true, value: structuredClone(document) };
  }

  async updateSettings(patch: PublicSettingsPatch): Promise<BridgeResult<PublicSettings>> {
    this.settings = publicSettingsSchema.parse({
      ...this.settings,
      ...patch,
      notifications: { ...this.settings.notifications, ...patch.notifications },
    });
    this.bumpRevision();
    this.emit('settings.changed', structuredClone(this.settings));
    await this.queuePersist();
    return { ok: true, value: structuredClone(this.settings) };
  }

  async focusTask(input: FocusTaskInput): Promise<BridgeResult<FocusTaskResult>> {
    return {
      ok: true,
      value: { status: 'unavailable', taskUid: input.taskUid, reason: 'cmux is not used in deterministic demo mode.' },
    };
  }

  async flushPersistence(): Promise<void> {
    await this.persistence;
  }

  dispose(): void {
    this.disposed = true;
    this.cancelScheduledTimers();
    this.subscribers.clear();
  }

  private applyDecisionReply(taskUid: string, key: string): void {
    const attention = this.fleetState.attention.find((item) => item.taskUid === taskUid && item.key === key);
    if (attention) {
      attention.status = 'sent-awaiting-confirmation';
      this.emit('attention.changed', structuredClone(attention));
    }
    const task = this.fleetState.fleet.tasks.find((item) => item.taskUid === taskUid);
    if (task) {
      task.timeline.push({
        eventId: `${task.diagnostics.taskId}:response`,
        type: 'response-sent',
        summary: 'Your response was sent to Firstmate',
        observedAt: this.clock.now().toISOString(),
        confidence: 'authoritative',
      });
      task.revision = `${task.revision}-response`;
      this.emit('task.changed', structuredClone(task));
    }
  }

  private scheduleNextWorkflowStep(): void {
    if (this.disposed || !this.fleetState.workflow) return;
    const delay = [120, 140, 180, 180, 150][this.fleetState.workflow.step] ?? 150;
    const cancel = this.clock.setTimer(delay, () => {
      this.cancelTimers.delete(cancel);
      this.runWorkflowStep();
    });
    this.cancelTimers.add(cancel);
  }

  private runWorkflowStep(): void {
    const workflow = this.fleetState.workflow;
    if (!workflow || this.disposed) return;
    const opening = this.conversationState.conversation.messages.find(
      (message) => message.messageId === `firstmate-${workflow.commandId}-opening`,
    );

    if (workflow.step === 0 && opening) {
      opening.text = 'I’m reviewing the request and separating the investigation from the final recommendation.';
      this.emit('message.changed', structuredClone(opening));
    }

    if (workflow.step === 1) {
      if (opening) {
        opening.text = 'I’ve started an independent review and will return the evidence here.';
        opening.status = 'complete';
        this.emit('message.changed', structuredClone(opening));
      }
      if (!this.fleetState.fleet.tasks.some((task) => task.taskUid === 'demo-home:auth-review')) {
        const task = createAuthTask();
        this.fleetState.fleet.tasks.push(task);
        this.emit('task.changed', structuredClone(task));
        this.emit('fleet.reconciled', structuredClone(this.fleetState.fleet));
      }
    }

    if (workflow.step === 2) {
      const task = this.findWorkflowTask();
      if (task) {
        task.timeline.push({
          eventId: 'auth-review:progress',
          type: 'progress-observed',
          summary: 'Compared the public error copy with support diagnostics',
          observedAt: this.clock.now().toISOString(),
          confidence: 'notification',
        });
        task.worker.detail = 'Comparing public guidance with support diagnostics';
        task.revision = 'auth-review-r2';
        task.diagnostics.snapshotRevision = task.revision;
        this.emit('task.changed', structuredClone(task));
      }
    }

    if (workflow.step === 3) {
      const task = this.findWorkflowTask();
      if (task) {
        completeTask(task);
        this.emit('task.changed', structuredClone(task));
        this.emit('fleet.reconciled', structuredClone(this.fleetState.fleet));
      }
    }

    if (workflow.step === 4) {
      this.conversationState.conversation.messages.push({
        messageId: `firstmate-${workflow.commandId}-summary`,
        role: 'firstmate',
        status: 'complete',
        text: '**Recommendation:** use one concise sign-in explanation for end users and preserve a structured failure category for support. The completed report includes the evidence and no code was changed.',
        createdAt: this.clock.now().toISOString(),
      });
      this.conversationState.conversation.sessionState = 'idle';
      this.emit(
        'message.changed',
        structuredClone(this.conversationState.conversation.messages.at(-1)!),
      );
      this.emit('conversation.reconciled', structuredClone(this.conversationState.conversation));
    }

    workflow.step += 1;
    if (workflow.step >= 5) this.fleetState.workflow = undefined;
    this.bumpRevision();
    void this.queuePersist();
    if (this.fleetState.workflow) this.scheduleNextWorkflowStep();
  }

  private findWorkflowTask(): TaskView | undefined {
    return this.fleetState.fleet.tasks.find((task) => task.taskUid === 'demo-home:auth-review');
  }

  private emit<T extends AppEvent['type']>(type: T, payload: Extract<AppEvent, { type: T }>['payload']): void {
    this.cursor.seq += 1;
    const event = appEventSchema.parse({
      schema: 'qd.app-event.v1',
      seq: this.cursor.seq,
      eventId: `fake-event-${this.cursor.seq}`,
      observedAt: this.clock.now().toISOString(),
      type,
      payload,
    });
    this.eventBuffer.push(event);
    if (this.eventBuffer.length > 200) this.eventBuffer.shift();
    for (const subscriber of this.subscribers.values()) subscriber(structuredClone(event));
  }

  private bumpRevision(): void {
    this.cursor.revision += 1;
    this.fleetState.fleet.sourceGeneratedAt = this.clock.now().toISOString();
  }

  private cancelScheduledTimers(): void {
    for (const cancel of this.cancelTimers) cancel();
    this.cancelTimers.clear();
  }

  private queuePersist(): Promise<void> {
    this.persistence = this.persistence.then(() => this.persistAll());
    return this.persistence;
  }

  private async persistAll(): Promise<void> {
    await Promise.all([
      this.store.write('conversation.v1.json', this.conversationState, conversationStateSchema),
      this.store.write('fleet.v1.json', this.fleetState, fleetStateSchema),
      this.store.write('settings.v1.json', this.settings, publicSettingsSchema),
      this.store.write('event-cursor.v1.json', this.cursor, cursorStateSchema),
    ]);
  }
}
