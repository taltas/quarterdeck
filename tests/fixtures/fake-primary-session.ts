import path from 'node:path';
import type { CommandReceipt } from '../../src/shared/contracts';

export type InstallationProbe =
  | { ok: true; root: string; home: string; snapshotExecutable: string }
  | {
      ok: false;
      error: {
        code: 'firstmate-install-not-found' | 'firstmate-install-invalid' | 'firstmate-home-mismatch';
        message: string;
        retryable: boolean;
      };
    };

export class FakeInstallationRegistry {
  private readonly valid = new Map<string, { home: string; snapshotExecutable: string }>();

  add(root: string, home: string): void {
    this.valid.set(path.resolve(root), {
      home: path.resolve(home),
      snapshotExecutable: path.join(path.resolve(root), 'bin', 'fm-fleet-snapshot.sh'),
    });
  }

  probe(root: string, expectedHome: string): InstallationProbe {
    const installation = this.valid.get(path.resolve(root));
    if (!installation) {
      return {
        ok: false,
        error: {
          code: 'firstmate-install-not-found',
          message: 'Firstmate was not found at the configured location. Choose a valid Firstmate installation.',
          retryable: false,
        },
      };
    }
    if (installation.home !== path.resolve(expectedHome)) {
      return {
        ok: false,
        error: {
          code: 'firstmate-home-mismatch',
          message: 'The selected Firstmate installation belongs to a different configured home.',
          retryable: false,
        },
      };
    }
    return { ok: true, root: path.resolve(root), ...installation };
  }
}

export type PrimaryEvent =
  | {
      eventId: string;
      seq: number;
      type: 'assistant.delta';
      messageId: string;
      deltaIndex: number;
      text: string;
    }
  | {
      eventId: string;
      seq: number;
      type: 'assistant.completed';
      messageId: string;
      finalDeltaCount: number;
    }
  | {
      eventId: string;
      seq: number;
      type: 'session.status';
      state: 'idle' | 'busy' | 'retrying' | 'error';
    };

export type PrimaryMessageSnapshot = {
  messageId: string;
  parts: string[];
  complete: boolean;
};

type ReconciledMessage = PrimaryMessageSnapshot & { text: string; completionCount: number };

export class FakePrimarySession {
  readonly commandLedger: Array<{ kind: 'send' | 'interrupt'; commandId: string; byteCount: number; result: string }> = [];
  readonly eventLedger: string[] = [];
  sessionState: 'idle' | 'busy' | 'retrying' | 'error' = 'idle';

  private readonly eventBytes = new Map<string, string>();
  private readonly deltas = new Map<string, Map<number, string>>();
  private readonly completed = new Set<string>();
  private readonly messages = new Map<string, ReconciledMessage>();
  private interruptResult: CommandReceipt = { status: 'accepted', commandId: 'placeholder' };

  send(commandId: string, text: string): CommandReceipt {
    const previous = this.commandLedger.find((entry) => entry.kind === 'send' && entry.commandId === commandId);
    if (previous) return { status: 'accepted', commandId };
    this.commandLedger.push({ kind: 'send', commandId, byteCount: Buffer.byteLength(text), result: 'accepted' });
    this.sessionState = 'busy';
    return { status: 'accepted', commandId };
  }

  setInterruptResult(result: 'accepted' | 'rejected' | 'outcome-unknown', message = 'The interrupt outcome is unavailable.'): void {
    this.interruptResult =
      result === 'accepted'
        ? { status: 'accepted', commandId: 'placeholder' }
        : {
            status: result,
            commandId: 'placeholder',
            error: {
              code: result === 'rejected' ? 'unsupported' : 'delivery-unknown',
              message,
              retryable: result === 'outcome-unknown',
            },
          };
  }

  interrupt(commandId: string): CommandReceipt {
    const receipt = structuredClone(this.interruptResult);
    receipt.commandId = commandId;
    this.commandLedger.push({
      kind: 'interrupt',
      commandId,
      byteCount: 0,
      result: receipt.status,
    });
    return receipt;
  }

  emit(event: PrimaryEvent): void {
    const serialized = JSON.stringify(event);
    const previous = this.eventBytes.get(event.eventId);
    if (previous) {
      if (previous !== serialized) throw new Error(`Conflicting duplicate event ${event.eventId}`);
      return;
    }
    this.eventBytes.set(event.eventId, serialized);
    this.eventLedger.push(event.eventId);

    if (event.type === 'session.status') {
      this.sessionState = event.state;
      return;
    }
    if (event.type === 'assistant.completed') {
      this.completed.add(event.messageId);
      const message = this.ensureMessage(event.messageId);
      message.complete = true;
      message.completionCount = 1;
      return;
    }

    const parts = this.deltas.get(event.messageId) ?? new Map<number, string>();
    const existing = parts.get(event.deltaIndex);
    if (existing !== undefined && existing !== event.text) {
      throw new Error(`Conflicting delta ${event.messageId}:${event.deltaIndex}`);
    }
    parts.set(event.deltaIndex, event.text);
    this.deltas.set(event.messageId, parts);
    this.applyContiguousLiveText(event.messageId);
  }

  reconcile(snapshots: PrimaryMessageSnapshot[]): void {
    for (const snapshot of snapshots) {
      const message = this.ensureMessage(snapshot.messageId);
      message.parts = [...snapshot.parts];
      message.text = snapshot.parts.join('');
      message.complete = snapshot.complete;
      message.completionCount = snapshot.complete || this.completed.has(snapshot.messageId) ? 1 : 0;
    }
  }

  message(messageId: string): ReconciledMessage | undefined {
    const message = this.messages.get(messageId);
    return message ? structuredClone(message) : undefined;
  }

  private applyContiguousLiveText(messageId: string): void {
    const parts = this.deltas.get(messageId) ?? new Map<number, string>();
    const contiguous: string[] = [];
    while (parts.has(contiguous.length)) contiguous.push(parts.get(contiguous.length)!);
    const message = this.ensureMessage(messageId);
    message.parts = contiguous;
    message.text = contiguous.join('');
  }

  private ensureMessage(messageId: string): ReconciledMessage {
    const existing = this.messages.get(messageId);
    if (existing) return existing;
    const created: ReconciledMessage = { messageId, parts: [], text: '', complete: false, completionCount: 0 };
    this.messages.set(messageId, created);
    return created;
  }
}

type PrimaryRecord = {
  home: string;
  serverId: string;
  sessionId: string;
  incarnation: number;
  session: FakePrimarySession;
};

export class FakePrimaryRegistry {
  readonly calls: string[] = [];
  serverStarts = 0;
  sessionStarts = 0;
  workerStarts = 0;
  notifications = 0;
  private readonly records = new Map<string, PrimaryRecord>();

  start(home: string): PrimaryRecord {
    const canonicalHome = path.resolve(home);
    const existing = this.records.get(canonicalHome);
    if (existing) return existing;
    this.calls.push('start');
    this.serverStarts += 1;
    this.sessionStarts += 1;
    const record = {
      home: canonicalHome,
      serverId: `server-${this.serverStarts}`,
      sessionId: `session-${this.sessionStarts}`,
      incarnation: 1,
      session: new FakePrimarySession(),
    };
    this.records.set(canonicalHome, record);
    return record;
  }

  reconnect(home: string): PrimaryRecord | undefined {
    this.calls.push('reconnect');
    return this.records.get(path.resolve(home));
  }

  closeApplication(): void {
    this.calls.push('disconnect');
  }

  recordNotification(key: string): void {
    if (this.calls.includes(`notification:${key}`)) return;
    this.calls.push(`notification:${key}`);
    this.notifications += 1;
  }
}
