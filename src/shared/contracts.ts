import { z } from 'zod';

export const CONTRACT_VERSION = 1 as const;

const nonEmptyString = z.string().trim().min(1);
const isoDateString = z.string().datetime({ offset: true });

export const safeErrorSchema = z
  .object({
    code: z.enum([
      'invalid-input',
      'invalid-home',
      'disconnected',
      'delivery-unknown',
      'external-primary',
      'primary-recovering',
      'artifact-unavailable',
      'cmux-unavailable',
      'unsupported',
      'internal',
    ]),
    message: nonEmptyString,
    retryable: z.boolean(),
    correlationId: z.string().optional(),
  })
  .strict();
export type SafeError = z.infer<typeof safeErrorSchema>;

export const commandReceiptSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('accepted'), commandId: nonEmptyString }).strict(),
  z
    .object({
      status: z.literal('rejected'),
      commandId: nonEmptyString,
      error: safeErrorSchema,
    })
    .strict(),
  z
    .object({
      status: z.literal('outcome-unknown'),
      commandId: nonEmptyString,
      error: safeErrorSchema,
    })
    .strict(),
]);
export type CommandReceipt = z.infer<typeof commandReceiptSchema>;

export const bridgeResultSchema = <T extends z.ZodType>(value: T) =>
  z.discriminatedUnion('ok', [
    z.object({ ok: z.literal(true), value }).strict(),
    z.object({ ok: z.literal(false), error: safeErrorSchema }).strict(),
  ]);
export type BridgeResult<T> = { ok: true; value: T } | { ok: false; error: SafeError };

export const connectionViewSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('unconfigured') }).strict(),
  z.object({ state: z.literal('connecting'), homeLabel: nonEmptyString }).strict(),
  z.object({ state: z.literal('ready'), homeLabel: nonEmptyString, ownership: z.literal('owned') }).strict(),
  z
    .object({
      state: z.literal('observed-only'),
      homeLabel: nonEmptyString,
      reason: z.enum(['external-primary', 'ownership-ambiguous']),
    })
    .strict(),
  z.object({ state: z.literal('disconnected'), homeLabel: nonEmptyString, error: safeErrorSchema }).strict(),
  z.object({ state: z.literal('error'), homeLabel: nonEmptyString.optional(), error: safeErrorSchema }).strict(),
]);
export type ConnectionView = z.infer<typeof connectionViewSchema>;

export const attachmentSchema = z
  .object({
    kind: z.literal('image'),
    name: nonEmptyString.max(255),
    mime: nonEmptyString.max(255),
    data: z.string().min(1),
  })
  .strict();
export type Attachment = z.infer<typeof attachmentSchema>;

export const conversationMessageSchema = z
  .object({
    messageId: nonEmptyString,
    role: z.enum(['captain', 'firstmate', 'system']),
    status: z.enum(['sending', 'sent', 'streaming', 'complete', 'aborted', 'uncertain']),
    text: z.string(),
    attachments: z.array(attachmentSchema).max(20).optional(),
    createdAt: isoDateString,
  })
  .strict();
export type ConversationMessage = z.infer<typeof conversationMessageSchema>;

export const conversationViewSchema = z
  .object({
    conversationId: nonEmptyString,
    sessionState: z.enum(['idle', 'busy', 'retrying', 'error']),
    messages: z.array(conversationMessageSchema),
  })
  .strict();
export type ConversationView = z.infer<typeof conversationViewSchema>;

export const artifactRefSchema = z
  .object({
    artifactId: nonEmptyString,
    kind: z.enum(['report', 'pr', 'local-result']),
    state: z.enum(['draft', 'available', 'ready', 'completed', 'missing']),
    label: nonEmptyString,
    url: z.string().url().optional(),
  })
  .strict();
export type ArtifactRef = z.infer<typeof artifactRefSchema>;

export const timelineEventSchema = z
  .object({
    eventId: nonEmptyString,
    type: z.enum([
      'request-received',
      'delegated',
      'worker-started',
      'progress-observed',
      'decision-required',
      'response-sent',
      'work-resumed',
      'external-wait',
      'report-ready',
      'failed',
      'completed',
      'interrupted',
    ]),
    summary: nonEmptyString,
    observedAt: isoDateString,
    confidence: z.enum(['authoritative', 'reconciled', 'notification', 'inferred']),
  })
  .strict();
export type TaskTimelineEvent = z.infer<typeof timelineEventSchema>;

export const taskDiagnosticsSchema = z
  .object({
    taskId: nonEmptyString,
    snapshotRevision: nonEmptyString,
    stateSource: z.enum(['run-step', 'pane', 'status-log', 'none', 'absent']),
    stateObservedAt: isoDateString,
    workerRuntime: z.string().optional(),
    model: z.string().optional(),
    sessionProvider: z.string().optional(),
    worktreeDisplayPath: z.string().optional(),
    reportDisplayPath: z.string().optional(),
  })
  .strict();
export type TaskDiagnostics = z.infer<typeof taskDiagnosticsSchema>;

export const taskEndpointSchema = z
  .object({
    backend: nonEmptyString,
    targetRecorded: z.boolean(),
    exists: z.boolean().nullable(),
    agentAlive: z.enum(['alive', 'dead', 'unknown', 'not_checked']),
    observedAt: isoDateString,
  })
  .strict();
export type TaskEndpoint = z.infer<typeof taskEndpointSchema>;

export const taskViewSchema = z
  .object({
    taskUid: nonEmptyString,
    title: nonEmptyString,
    project: nonEmptyString,
    kind: z.enum(['ship', 'scout', 'secondmate', 'captain', 'unknown']),
    queue: z
      .object({
        state: z.enum(['in-flight', 'queued', 'done', 'absent']),
        reason: z.string().optional(),
      })
      .strict(),
    worker: z
      .object({
        state: z.enum(['working', 'parked', 'blocked', 'paused', 'done', 'failed', 'unknown', 'absent']),
        source: z.enum(['run-step', 'pane', 'status-log', 'none', 'absent']),
        detail: z.string().optional(),
        observedAt: isoDateString,
      })
      .strict(),
    endpoint: taskEndpointSchema.optional(),
    openConcerns: z.array(
      z
        .object({
          key: nonEmptyString,
          verb: z.enum(['needs-decision', 'blocked']),
          audience: z.enum(['captain', 'firstmate', 'unknown']),
          summary: nonEmptyString,
        })
        .strict(),
    ),
    artifacts: z.array(artifactRefSchema),
    timeline: z.array(timelineEventSchema),
    diagnostics: taskDiagnosticsSchema,
    consistency: z.array(z.string()),
    revision: nonEmptyString,
  })
  .strict();
export type TaskView = z.infer<typeof taskViewSchema>;

export const fleetViewSchema = z
  .object({
    sourceGeneratedAt: isoDateString,
    tasks: z.array(taskViewSchema),
  })
  .strict();
export type FleetView = z.infer<typeof fleetViewSchema>;

export const attentionItemSchema = z
  .object({
    attentionId: nonEmptyString,
    taskUid: nonEmptyString,
    key: nonEmptyString,
    kind: z.enum(['decision', 'approval', 'credential', 'blocker', 'failure']),
    status: z.enum(['open', 'sending', 'sent-awaiting-confirmation', 'uncertain']),
    title: nonEmptyString,
    detail: nonEmptyString,
  })
  .strict();
export type AttentionItem = z.infer<typeof attentionItemSchema>;

export const publicSettingsSchema = z
  .object({
    theme: z.enum(['system', 'light', 'dark']),
    textSize: z.enum(['default', 'larger']),
    notifications: z
      .object({
        enabled: z.boolean(),
        decisions: z.boolean(),
        failures: z.boolean(),
        artifacts: z.boolean(),
        completions: z.boolean(),
        hideDetail: z.boolean(),
      })
      .strict(),
  })
  .strict();
export type PublicSettings = z.infer<typeof publicSettingsSchema>;

export const publicSettingsPatchSchema = z
  .object({
    theme: z.enum(['system', 'light', 'dark']).optional(),
    textSize: z.enum(['default', 'larger']).optional(),
    notifications: publicSettingsSchema.shape.notifications.partial().optional(),
  })
  .strict();
export type PublicSettingsPatch = z.infer<typeof publicSettingsPatchSchema>;

export const diagnosticsViewSchema = z
  .object({
    mode: z.enum(['fake', 'production']),
    health: z.enum(['healthy', 'stale', 'error']),
    adapter: z.enum(['deterministic-fake', 'firstmate-opencode']),
    lastEventSeq: z.number().int().nonnegative(),
    stateFileCount: z.number().int().nonnegative(),
    capabilities: z.array(z.string()),
  })
  .strict();
export type DiagnosticsView = z.infer<typeof diagnosticsViewSchema>;

export const artifactDocumentSchema = z
  .object({
    artifactId: nonEmptyString,
    format: z.literal('markdown'),
    markdown: z.string().max(256_000),
    modifiedAt: isoDateString,
    state: artifactRefSchema.shape.state,
  })
  .strict();
export type ArtifactDocument = z.infer<typeof artifactDocumentSchema>;

export const appSnapshotSchema = z
  .object({
    schema: z.literal('qd.app-snapshot.v1'),
    revision: nonEmptyString,
    throughSeq: z.number().int().nonnegative(),
    generatedAt: isoDateString,
    connection: connectionViewSchema,
    conversation: conversationViewSchema,
    fleet: fleetViewSchema,
    attention: z.array(attentionItemSchema),
    settings: publicSettingsSchema,
    diagnostics: diagnosticsViewSchema,
  })
  .strict();
export type AppSnapshot = z.infer<typeof appSnapshotSchema>;

const eventBase = z.object({
  schema: z.literal('qd.app-event.v1'),
  seq: z.number().int().positive(),
  eventId: nonEmptyString,
  observedAt: isoDateString,
});

export const appEventSchema = z.discriminatedUnion('type', [
  eventBase.extend({ type: z.literal('connection.changed'), payload: connectionViewSchema }).strict(),
  eventBase.extend({ type: z.literal('conversation.reconciled'), payload: conversationViewSchema }).strict(),
  eventBase.extend({ type: z.literal('message.changed'), payload: conversationMessageSchema }).strict(),
  eventBase.extend({ type: z.literal('fleet.reconciled'), payload: fleetViewSchema }).strict(),
  eventBase.extend({ type: z.literal('task.changed'), payload: taskViewSchema }).strict(),
  eventBase.extend({ type: z.literal('attention.reconciled'), payload: z.array(attentionItemSchema) }).strict(),
  eventBase.extend({ type: z.literal('attention.changed'), payload: attentionItemSchema.nullable() }).strict(),
  eventBase.extend({ type: z.literal('settings.changed'), payload: publicSettingsSchema }).strict(),
  eventBase.extend({ type: z.literal('command.result'), payload: commandReceiptSchema }).strict(),
]);
export type AppEvent = z.infer<typeof appEventSchema>;

export const eventSubscriptionSchema = z.discriminatedUnion('replay', [
  z
    .object({
      subscriptionId: nonEmptyString,
      replay: z.literal('complete'),
      liveFromSeq: z.number().int().nonnegative(),
    })
    .strict(),
  z
    .object({
      replay: z.literal('resync-required'),
      oldestAvailableSeq: z.number().int().nonnegative(),
    })
    .strict(),
]);
export type EventSubscription = z.infer<typeof eventSubscriptionSchema>;

export const getSnapshotResultSchema = bridgeResultSchema(appSnapshotSchema);
export const subscribeInputSchema = z.object({ afterSeq: z.number().int().nonnegative() }).strict();
export const subscribeResultSchema = bridgeResultSchema(eventSubscriptionSchema);
export const unsubscribeInputSchema = z.object({ subscriptionId: nonEmptyString }).strict();
export const sendMessageInputSchema = z
  .object({
    commandId: nonEmptyString,
    text: z.string().trim().min(1).max(32_000),
    attachments: z.array(attachmentSchema).max(20).optional(),
    decisionRef: z
      .object({ taskUid: nonEmptyString, key: nonEmptyString, verb: z.enum(['needs-decision', 'blocked']) })
      .strict()
      .optional(),
  })
  .strict();
export type SendMessageInput = z.infer<typeof sendMessageInputSchema>;
export const interruptInputSchema = z.object({ commandId: nonEmptyString }).strict();
export type InterruptInput = z.infer<typeof interruptInputSchema>;
export const readArtifactInputSchema = z.object({ artifactId: nonEmptyString }).strict();
export const readArtifactResultSchema = bridgeResultSchema(artifactDocumentSchema);
export const updateSettingsResultSchema = bridgeResultSchema(publicSettingsSchema);
export const retryConnectionResultSchema = bridgeResultSchema(z.void());
export const openExternalInputSchema = z
  .object({ url: z.string().url(), commandId: nonEmptyString })
  .strict();

export const focusTaskInputSchema = z
  .object({ taskUid: nonEmptyString, commandId: nonEmptyString })
  .strict();
export type FocusTaskInput = z.infer<typeof focusTaskInputSchema>;
export const focusTaskResultSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('focused'), taskUid: nonEmptyString }).strict(),
  z
    .object({
      status: z.enum(['unavailable', 'ambiguous']),
      taskUid: nonEmptyString,
      reason: nonEmptyString,
    })
    .strict(),
]);
export type FocusTaskResult = z.infer<typeof focusTaskResultSchema>;
export const focusTaskBridgeResultSchema = bridgeResultSchema(focusTaskResultSchema);

export const notificationActivationSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('conversation') }).strict(),
  z.object({ kind: z.literal('task'), taskUid: nonEmptyString }).strict(),
]);
export type NotificationActivation = z.infer<typeof notificationActivationSchema>;

export interface QuarterdeckBridge {
  getSnapshot(): Promise<BridgeResult<AppSnapshot>>;
  subscribe(input: { afterSeq: number }, listener: (event: AppEvent) => void): Promise<BridgeResult<EventSubscription>>;
  unsubscribe(input: { subscriptionId: string }): void;
  sendCaptainMessage(input: SendMessageInput): Promise<CommandReceipt>;
  interruptPrimary(input: InterruptInput): Promise<CommandReceipt>;
  retryConnection(): Promise<BridgeResult<void>>;
  readArtifact(input: { artifactId: string }): Promise<BridgeResult<ArtifactDocument>>;
  updateSettings(patch: PublicSettingsPatch): Promise<BridgeResult<PublicSettings>>;
  focusTask(input: FocusTaskInput): Promise<BridgeResult<FocusTaskResult>>;
  onNotificationActivation(listener: (target: NotificationActivation) => void): () => void;
  openExternalHttps(input: { url: string; commandId: string }): Promise<CommandReceipt>;
}

declare global {
  interface Window {
    quarterdeck: QuarterdeckBridge;
  }
}
