import type { ConversationView, FleetView, InterruptInput, SendMessageInput } from './contracts';
import type { CommandReceipt } from './contracts';

export interface PrimarySessionAdapter {
  reconnect(): Promise<ConversationView>;
  sendCaptainMessage(input: SendMessageInput): Promise<CommandReceipt>;
  interrupt(input: InterruptInput): Promise<CommandReceipt>;
}

export interface FleetSnapshotSource {
  read(): Promise<FleetView>;
}

export interface Clock {
  now(): Date;
  setTimer(delayMs: number, callback: () => void): () => void;
}
