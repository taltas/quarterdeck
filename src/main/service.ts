import type {
  AppEvent,
  AppSnapshot,
  ArtifactDocument,
  BridgeResult,
  CommandReceipt,
  EventSubscription,
  FocusTaskInput,
  FocusTaskResult,
  InterruptInput,
  PublicSettings,
  PublicSettingsPatch,
  SendMessageInput,
} from '../shared/contracts';

export interface QuarterdeckService {
  initialize(): Promise<void>;
  getSnapshot(): BridgeResult<AppSnapshot>;
  subscribe(afterSeq: number, listener: (event: AppEvent) => void): BridgeResult<EventSubscription>;
  unsubscribe(subscriptionId: string): void;
  sendCaptainMessage(input: SendMessageInput): Promise<CommandReceipt>;
  interruptPrimary(input: InterruptInput): Promise<CommandReceipt>;
  retryConnection(): Promise<BridgeResult<void>>;
  readArtifact(artifactId: string): BridgeResult<ArtifactDocument> | Promise<BridgeResult<ArtifactDocument>>;
  updateSettings(patch: PublicSettingsPatch): Promise<BridgeResult<PublicSettings>>;
  focusTask(input: FocusTaskInput): Promise<BridgeResult<FocusTaskResult>>;
  dispose(): void | Promise<void>;
}
