import { createHash } from 'node:crypto';
import path from 'node:path';
import {
  appEventSchema,
  appSnapshotSchema,
  publicSettingsSchema,
  type AppEvent,
  type AppSnapshot,
  type ArtifactDocument,
  type AttentionItem,
  type BridgeResult,
  type CommandReceipt,
  type ConversationView,
  type EventSubscription,
  type FocusTaskInput,
  type FocusTaskResult,
  type InterruptInput,
  type PublicSettings,
  type PublicSettingsPatch,
  type SendMessageInput,
} from '../../shared/contracts';
import type { PrimaryConnectionResult } from '../../shared/adapters';
import type { QuarterdeckService } from '../service';
import { AtomicJsonStore } from '../persistence/atomic-store';
import { ArtifactRepository } from './artifact-repository';
import { CmuxAdapter } from './cmux-adapter';
import { ElectronCredentialStore } from './electron-credential-store';
import { FirstmateFleetSnapshotSource } from './fleet-snapshot-source';
import { InstallationError, validateFirstmateInstallation, type ValidatedInstallation } from './installation';
import { SafeLogger } from './logger';
import {
  NotificationCoordinator,
  type NativeNotificationSink,
} from './notifications';
import { OpenCodePrimarySessionAdapter, type CredentialStore } from './opencode-primary-session-adapter';
import { credentialEnvironmentValues, Redactor } from './redaction';
import {
  loadProductionSettings,
  productionSettingsSchema,
  saveProductionSettings,
  unconfiguredProductionSettings,
  type ProductionSettings,
  type ProductionSettingsOverrides,
} from './settings';

type Subscriber = (event: AppEvent) => void;

function taskIsCompleted(task: AppSnapshot['fleet']['tasks'][number]): boolean {
  return task.queue.state === 'done' || task.worker.state === 'done';
}

export function filterCompletedTasks(
  fleet: AppSnapshot['fleet'],
  visibility: ProductionSettings['completedTaskVisibility'],
): AppSnapshot['fleet'] {
  if (visibility === 'all') return fleet;
  const active = fleet.tasks.filter((task) => !taskIsCompleted(task));
  if (visibility === 'hidden') return { ...fleet, tasks: active };
  const recent = fleet.tasks
    .filter(taskIsCompleted)
    .sort((left, right) => Date.parse(right.worker.observedAt) - Date.parse(left.worker.observedAt))
    .slice(0, 10);
  const visible = new Set([...active, ...recent].map((task) => task.taskUid));
  return { ...fleet, tasks: fleet.tasks.filter((task) => visible.has(task.taskUid)) };
}

const placeholderConversation = (): ConversationView => ({
  conversationId: 'conversation-unavailable',
  sessionState: 'idle',
  messages: [
    {
      messageId: 'quarterdeck-production-status',
      role: 'system',
      status: 'complete',
      text: 'Configure and connect an owned OpenCode primary to send captain messages.',
      createdAt: new Date(0).toISOString(),
    },
  ],
});

export class ProductionQuarterdeckService implements QuarterdeckService {
  private settings!: ProductionSettings;
  private publicSettings!: PublicSettings;
  private installation: ValidatedInstallation | undefined;
  private connection: AppSnapshot['connection'] = { state: 'unconfigured' };
  private conversation = placeholderConversation();
  private fleet: AppSnapshot['fleet'] = { sourceGeneratedAt: new Date(0).toISOString(), tasks: [] };
  private attention: AttentionItem[] = [];
  private fleetSource: FirstmateFleetSnapshotSource | undefined;
  private primary: OpenCodePrimarySessionAdapter | undefined;
  private artifacts: ArtifactRepository | undefined;
  private cmux: CmuxAdapter | undefined;
  private notifications: NotificationCoordinator | undefined;
  private logger: SafeLogger | undefined;
  private readonly subscribers = new Map<string, Subscriber>();
  private readonly eventBuffer: AppEvent[] = [];
  private eventBufferBytes = 0;
  private seq = 0;
  private revision = 1;
  private subscriptionCounter = 0;
  private primaryBusySince: number | undefined;
  private stateFileCount = 0;

  constructor(
    private readonly store: AtomicJsonStore,
    private readonly notificationSink: NativeNotificationSink,
    private readonly options: {
      settingsOverrides?: ProductionSettingsOverrides;
      environment?: NodeJS.ProcessEnv;
      credentialStore?: CredentialStore;
      fleetRefreshIntervalMs?: number;
    } = {},
  ) {}

  async initialize(): Promise<void> {
    await this.store.initialize();
    try {
      this.settings = await loadProductionSettings({
        store: this.store,
        ...(this.options.settingsOverrides ? { overrides: this.options.settingsOverrides } : {}),
        ...(this.options.environment ? { environment: this.options.environment } : {}),
      });
    } catch {
      this.settings = unconfiguredProductionSettings();
      this.publicSettings = this.toPublicSettings();
      this.connection = {
        state: 'error',
        error: {
          code: 'invalid-home',
          message: 'Quarterdeck settings are invalid. Correct the configured production paths and try again.',
          retryable: false,
        },
      };
      await this.refreshStateFileCount();
      return;
    }
    this.publicSettings = this.toPublicSettings();
    const environment = this.options.environment ?? process.env;
    const redactor = new Redactor({
      knownSecrets: credentialEnvironmentValues(environment),
      privatePaths: [this.settings.firstmateHome, this.settings.firstmateCodeRoot, this.settings.projectsDirectory].map(
        (value) => value ?? undefined,
      ),
    });
    this.logger = new SafeLogger(path.join(this.store.getRoot(), 'logs', 'quarterdeck.log'), this.settings.logLevel, redactor);
    await this.logger.initialize();

    try {
      this.installation = await validateFirstmateInstallation(this.settings);
    } catch (error) {
      if (error instanceof InstallationError && ['code-root-unconfigured', 'home-unconfigured'].includes(error.code)) {
        this.connection = { state: 'unconfigured' };
      } else {
        this.connection = {
          state: 'error',
          error: {
            code: 'invalid-home',
            message: error instanceof InstallationError ? error.message : 'The Firstmate installation could not be validated.',
            retryable: false,
          },
        };
      }
      this.logger.log('warn', 'installation-validation-failed', {
        code: error instanceof InstallationError ? error.code : 'unknown',
      });
      await this.refreshStateFileCount();
      return;
    }

    this.connection = { state: 'connecting', homeLabel: path.basename(this.installation.home) };
    this.notifications = new NotificationCoordinator(
      this.store,
      this.notificationSink,
      this.settings.notifications,
      createHash('sha256').update(this.installation.home).digest('hex'),
    );
    await this.notifications.initialize();
    this.fleetSource = new FirstmateFleetSnapshotSource(this.installation, this.store, {
      environment,
      redactor,
      ...(this.options.fleetRefreshIntervalMs !== undefined
        ? { refreshIntervalMs: this.options.fleetRefreshIntervalMs }
        : {}),
    });
    await this.fleetSource.initialize();
    const cached = this.fleetSource.read();
    if (cached) this.applyFleet(cached, false);
    this.artifacts = new ArtifactRepository(this.installation, this.fleetSource, redactor);
    this.cmux = new CmuxAdapter(this.settings.cmux, { environment });
    await this.fleetSource.start((fleet) => this.applyFleet(fleet, true));

    const credentialStore = this.options.credentialStore ?? new ElectronCredentialStore(this.store);
    this.primary = new OpenCodePrimarySessionAdapter(
      this.installation,
      this.settings,
      this.store,
      credentialStore,
      { redactor, environment },
    );
    this.primary.subscribe((conversation) => this.applyConversation(conversation));
    this.primary.subscribeConnection((result) => this.applyPrimaryResult(result));
    try {
      const reconnected = await this.primary.reconnect();
      const result = reconnected.state === 'not-found' ? await this.primary.start() : reconnected;
      this.applyPrimaryResult(result);
    } catch {
      this.connection = {
        state: 'disconnected',
        homeLabel: path.basename(this.installation.home),
        error: {
          code: 'disconnected',
          message: 'The fleet is available, but the owned OpenCode primary could not connect.',
          retryable: true,
        },
      };
      this.logger.log('warn', 'primary-connect-failed');
    }
    await this.refreshStateFileCount();
  }

  getSnapshot(): BridgeResult<AppSnapshot> {
    const health = this.fleetSource?.getHealth().state ?? (this.installation ? 'error' : 'healthy');
    return {
      ok: true,
      value: appSnapshotSchema.parse({
        schema: 'qd.app-snapshot.v1',
        revision: `production-r${this.revision}`,
        throughSeq: this.seq,
        generatedAt: new Date().toISOString(),
        connection: this.connection,
        conversation: this.conversation,
        fleet: this.fleet,
        attention: this.attention,
        settings: this.publicSettings,
        diagnostics: {
          mode: 'production',
          health,
          adapter: 'firstmate-opencode',
          lastEventSeq: this.seq,
          stateFileCount: this.stateFileCount,
          capabilities: this.primary?.diagnostics().state === 'connected'
            ? ['structured-send', 'structured-events', 'structured-state', 'structured-interrupt', 'conversation-resume']
            : ['read-only-fleet'],
        },
      }),
    };
  }

  subscribe(afterSeq: number, listener: Subscriber): BridgeResult<EventSubscription> {
    const oldest = this.eventBuffer[0]?.seq ?? this.seq;
    if (afterSeq > this.seq || (this.eventBuffer.length > 0 && afterSeq < oldest - 1)) {
      return { ok: true, value: { replay: 'resync-required', oldestAvailableSeq: oldest } };
    }
    const subscriptionId = `production-subscription-${++this.subscriptionCounter}`;
    this.subscribers.set(subscriptionId, listener);
    for (const event of this.eventBuffer) if (event.seq > afterSeq) listener(structuredClone(event));
    return { ok: true, value: { replay: 'complete', subscriptionId, liveFromSeq: this.seq + 1 } };
  }

  unsubscribe(subscriptionId: string): void {
    this.subscribers.delete(subscriptionId);
  }

  async sendCaptainMessage(input: SendMessageInput): Promise<CommandReceipt> {
    if (this.connection.state !== 'ready' || !this.primary) {
      return {
        status: 'rejected',
        commandId: input.commandId,
        error: {
          code: this.connection.state === 'observed-only' ? 'external-primary' : 'disconnected',
          message:
            this.connection.state === 'observed-only'
              ? 'An external Firstmate primary is active. Quarterdeck will not send through it.'
              : 'A validated owned OpenCode primary is required before sending.',
          retryable: this.connection.state !== 'observed-only',
        },
      };
    }
    const receipt = await this.primary.sendCaptainMessage(input);
    await this.refreshStateFileCount();
    this.emit('command.result', receipt);
    return receipt;
  }

  async interruptPrimary(input: InterruptInput): Promise<CommandReceipt> {
    if (this.connection.state !== 'ready' || !this.primary) {
      return {
        status: 'rejected',
        commandId: input.commandId,
        error: { code: 'disconnected', message: 'The owned OpenCode primary is not connected.', retryable: true },
      };
    }
    const receipt = await this.primary.interrupt(input);
    await this.refreshStateFileCount();
    this.emit('command.result', receipt);
    return receipt;
  }

  async retryConnection(): Promise<BridgeResult<void>> {
    if (!this.installation || !this.primary) {
      return {
        ok: false,
        error: { code: 'invalid-home', message: 'Configure a valid Firstmate home before reconnecting.', retryable: false },
      };
    }
    await this.fleetSource?.refresh();
    const result = await this.primary.reconnect();
    this.applyPrimaryResult(result);
    return result.state === 'connected'
      ? { ok: true, value: undefined }
      : {
          ok: false,
          error: {
            code:
              result.state === 'observed-only'
                ? 'external-primary'
                : result.state === 'recovering'
                  ? 'primary-recovering'
                  : 'disconnected',
            message:
              result.state === 'recovering'
                ? result.message
                : result.state === 'not-found'
                  ? 'No recorded primary is available to reconnect. Starting a replacement requires separate action.'
                  : 'The recorded primary cannot be controlled by Quarterdeck.',
            retryable: result.state !== 'observed-only',
          },
        };
  }

  readArtifact(artifactId: string): Promise<BridgeResult<ArtifactDocument>> | BridgeResult<ArtifactDocument> {
    return (
      this.artifacts?.read(artifactId) ?? {
        ok: false,
        error: { code: 'artifact-unavailable', message: 'This report is unavailable.', retryable: true },
      }
    );
  }

  async updateSettings(patch: PublicSettingsPatch): Promise<BridgeResult<PublicSettings>> {
    this.publicSettings = publicSettingsSchema.parse({
      ...this.publicSettings,
      ...patch,
      notifications: { ...this.publicSettings.notifications, ...patch.notifications },
    });
    this.settings = productionSettingsSchema.parse({
      ...this.settings,
      theme: this.publicSettings.theme,
      textSize: this.publicSettings.textSize,
      notifications: {
        enabled: this.publicSettings.notifications.enabled,
        captainInput: this.publicSettings.notifications.decisions,
        taskFailure: this.publicSettings.notifications.failures,
        longTurnCompletion: this.publicSettings.notifications.artifacts,
        taskCompletion: this.publicSettings.notifications.completions,
        hideDetail: this.publicSettings.notifications.hideDetail,
      },
    });
    await saveProductionSettings(this.store, this.settings);
    this.notifications?.updatePreferences(this.settings.notifications);
    this.bumpRevision();
    this.emit('settings.changed', structuredClone(this.publicSettings));
    return { ok: true, value: structuredClone(this.publicSettings) };
  }

  async focusTask(input: FocusTaskInput): Promise<BridgeResult<FocusTaskResult>> {
    const association = this.fleetSource?.associations()[input.taskUid];
    if (!association || !this.cmux) {
      return {
        ok: true,
        value: { status: 'unavailable', taskUid: input.taskUid, reason: 'No cmux association is recorded for this task.' },
      };
    }
    return { ok: true, value: await this.cmux.focus(association) };
  }

  async dispose(): Promise<void> {
    await this.primary?.dispose();
    this.fleetSource?.dispose();
    this.subscribers.clear();
    await Promise.all([this.notifications?.flush(), this.logger?.flush()]);
  }

  private applyPrimaryResult(result: PrimaryConnectionResult): void {
    const homeLabel = this.installation ? path.basename(this.installation.home) : 'Firstmate';
    if (result.state === 'connected') {
      this.conversation = result.conversation;
      this.connection = { state: 'ready', homeLabel, ownership: 'owned' };
    } else if (result.state === 'observed-only') {
      this.connection = { state: 'observed-only', homeLabel, reason: result.reason };
    } else {
      this.connection = {
        state: 'disconnected',
        homeLabel,
        error: {
          code: result.state === 'recovering' ? 'primary-recovering' : 'disconnected',
          message:
            result.state === 'recovering'
              ? result.message
              : 'No Quarterdeck-owned OpenCode primary could be found.',
          retryable: true,
        },
      };
    }
    this.bumpRevision();
    this.emit('connection.changed', structuredClone(this.connection));
  }

  private applyConversation(conversation: ConversationView): void {
    const previous = this.conversation;
    if (previous.sessionState !== 'busy' && conversation.sessionState === 'busy') this.primaryBusySince = Date.now();
    if (previous.sessionState === 'busy' && conversation.sessionState === 'idle' && this.primaryBusySince) {
      const last = [...conversation.messages].reverse().find((message) => message.role === 'firstmate' && message.status === 'complete');
      if (last) {
        this.notifications?.notifyLongTurnCompleted({
          sessionId: conversation.conversationId,
          messageId: last.messageId,
          durationMs: Date.now() - this.primaryBusySince,
          summary: last.text,
        });
      }
      this.primaryBusySince = undefined;
    }
    this.conversation = structuredClone(conversation);
    this.bumpRevision();
    this.emit('conversation.reconciled', structuredClone(conversation));
  }

  private applyFleet(fleet: AppSnapshot['fleet'], emit: boolean): void {
    this.notifications?.reconcileFleet(fleet);
    const visible = filterCompletedTasks(fleet, this.settings.completedTaskVisibility);
    this.fleet = structuredClone(visible);
    this.attention = this.deriveAttention(visible);
    this.bumpRevision();
    if (emit) {
      this.emit('fleet.reconciled', structuredClone(this.fleet));
      this.emit('attention.reconciled', structuredClone(this.attention));
    }
  }

  private deriveAttention(fleet: AppSnapshot['fleet']): AttentionItem[] {
    const items: AttentionItem[] = [];
    for (const task of fleet.tasks) {
      for (const concern of task.openConcerns.filter((item) => item.audience === 'captain')) {
        items.push({
          attentionId: `attention-${task.taskUid}-${concern.key}`,
          taskUid: task.taskUid,
          key: concern.key,
          kind: concern.verb === 'needs-decision' ? 'decision' : 'blocker',
          status: 'open',
          title: concern.verb === 'needs-decision' ? 'Your input is needed' : 'Work is blocked',
          detail: concern.summary,
        });
      }
      if (task.worker.state === 'failed') {
        items.push({
          attentionId: `attention-${task.taskUid}-failure`,
          taskUid: task.taskUid,
          key: 'failure',
          kind: 'failure',
          status: 'open',
          title: `${task.title} failed`,
          detail: task.worker.detail ?? 'Firstmate reported a task failure.',
        });
      }
    }
    return items;
  }

  private toPublicSettings(): PublicSettings {
    return publicSettingsSchema.parse({
      theme: this.settings.theme,
      textSize: this.settings.textSize,
      notifications: {
        enabled: this.settings.notifications.enabled,
        decisions: this.settings.notifications.captainInput,
        failures: this.settings.notifications.taskFailure,
        artifacts: this.settings.notifications.longTurnCompletion,
        completions: this.settings.notifications.taskCompletion,
        hideDetail: this.settings.notifications.hideDetail,
      },
    });
  }

  private bumpRevision(): void {
    this.revision += 1;
  }

  private async refreshStateFileCount(): Promise<void> {
    const names = [
      'production-settings.v1.json',
      'fleet-cache.v1.json',
      'notification-state.v1.json',
      'primary-session.v1.json',
      'primary-command-ledger.v1.json',
      'encrypted-credentials.v1.json',
    ];
    this.stateFileCount = (await Promise.all(names.map((name) => this.store.exists(name)))).filter(Boolean).length;
  }

  private emit<T extends AppEvent['type']>(type: T, payload: Extract<AppEvent, { type: T }>['payload']): void {
    this.seq += 1;
    const event = appEventSchema.parse({
      schema: 'qd.app-event.v1',
      seq: this.seq,
      eventId: `production-event-${this.seq}`,
      observedAt: new Date().toISOString(),
      type,
      payload,
    });
    this.eventBuffer.push(event);
    this.eventBufferBytes += Buffer.byteLength(JSON.stringify(event));
    while (this.eventBuffer.length > 200 || this.eventBufferBytes > 2_097_152) {
      const removed = this.eventBuffer.shift();
      if (removed) this.eventBufferBytes -= Buffer.byteLength(JSON.stringify(removed));
    }
    for (const subscriber of this.subscribers.values()) subscriber(structuredClone(event));
  }
}
