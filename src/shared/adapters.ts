import type { ConversationView, FleetView, InterruptInput, SendMessageInput } from './contracts';
import type { CommandReceipt } from './contracts';

export type PrimaryCapability =
  | 'structured-send'
  | 'structured-events'
  | 'structured-state'
  | 'structured-interrupt'
  | 'conversation-resume';

export type PrimaryConnectionResult =
  | { state: 'connected'; conversation: ConversationView; capabilities: PrimaryCapability[] }
  | { state: 'not-found' }
  | { state: 'recovering'; message: string }
  | { state: 'observed-only'; reason: 'external-primary' | 'ownership-ambiguous' };

export interface PrimarySessionAdapter {
  probe(): Promise<{ version: string; capabilities: PrimaryCapability[] }>;
  start(): Promise<PrimaryConnectionResult>;
  attach(sessionId: string): Promise<PrimaryConnectionResult>;
  reconnect(): Promise<PrimaryConnectionResult>;
  subscribe(listener: (conversation: ConversationView) => void): () => void;
  sendCaptainMessage(input: SendMessageInput): Promise<CommandReceipt>;
  interrupt(input: InterruptInput): Promise<CommandReceipt>;
  terminate(): Promise<boolean>;
  diagnostics(): { state: string; entries: string[] };
  dispose(): void;
}

export interface FleetSnapshotSource {
  initialize(): Promise<void>;
  read(): FleetView | undefined;
  refresh(): Promise<FleetView | undefined>;
  start(listener: (fleet: FleetView) => void): Promise<void>;
  getHealth(): { state: 'healthy' | 'stale' | 'error'; message?: string };
  dispose(): void;
}

export interface Clock {
  now(): Date;
  setTimer(delayMs: number, callback: () => void): () => void;
}
