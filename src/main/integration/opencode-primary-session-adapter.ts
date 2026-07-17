import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { z } from 'zod';
import type {
  PrimaryCapability,
  PrimaryConnectionResult,
  PrimarySessionAdapter,
} from '../../shared/adapters';
import type {
  CommandReceipt,
  ConversationMessage,
  ConversationView,
  InterruptInput,
  SendMessageInput,
} from '../../shared/contracts';
import { AtomicJsonStore } from '../persistence/atomic-store';
import { SpawnCommandRunner, safeChildEnvironment, type CommandRunner } from './command';
import type { ValidatedInstallation } from './installation';
import {
  HomeOwnershipLock,
  SystemProcessInspector,
  observeFirstmatePrimary,
  processMatches,
  type ProcessInspector,
} from './primary-ownership';
import { Redactor } from './redaction';
import type { ProductionSettings } from './settings';

const CAPABILITIES: PrimaryCapability[] = [
  'structured-send',
  'structured-events',
  'structured-state',
  'structured-interrupt',
  'conversation-resume',
];

const primaryManifestSchema = z
  .object({
    schema: z.literal('qd.primary-session.v1'),
    homeHash: z.string(),
    generation: z.string(),
    sessionId: z.string().nullable(),
    pid: z.number().int().positive(),
    startToken: z.string(),
    executable: z.string(),
    endpoint: z.string().url(),
    credentialRef: z.string(),
    codeRoot: z.string(),
    home: z.string(),
    createdAt: z.string().datetime({ offset: true }),
  })
  .strict();
type PrimaryManifest = z.infer<typeof primaryManifestSchema>;

const commandRecordSchema = z
  .object({
    kind: z.enum(['send', 'interrupt']),
    status: z.enum(['dispatching', 'acknowledged', 'rejected', 'outcome-unknown']),
    messageId: z.string().optional(),
  })
  .strict();
const commandLedgerSchema = z
  .object({ schema: z.literal('qd.primary-command-ledger.v1'), records: z.record(z.string(), commandRecordSchema) })
  .strict();
type CommandLedger = z.infer<typeof commandLedgerSchema>;

const healthSchema = z.object({ healthy: z.literal(true), version: z.string().optional() }).passthrough();
const sessionSchema = z
  .object({
    id: z.string(),
    location: z.object({ directory: z.string() }).passthrough(),
  })
  .passthrough();

export interface CredentialStore {
  create(): Promise<{ ref: string; secret: string }>;
  read(ref: string): Promise<string | undefined>;
}

export class MemoryCredentialStore implements CredentialStore {
  private readonly values = new Map<string, string>();

  async create(): Promise<{ ref: string; secret: string }> {
    const ref = `credential-${randomUUID()}`;
    const secret = randomBytes(32).toString('base64url');
    this.values.set(ref, secret);
    return { ref, secret };
  }

  async read(ref: string): Promise<string | undefined> {
    return this.values.get(ref);
  }
}

export type OwnedServerProcess = {
  pid: number;
  startToken: string;
  executable: string;
  url: string;
  close(): void;
};

export interface OpenCodeServerLauncher {
  probe(executable: string): Promise<string>;
  launch(input: {
    executable: string;
    cwd: string;
    home: string;
    password: string;
  }): Promise<OwnedServerProcess>;
}

const HARNESS_SECRET_ALLOWLIST = [
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'XAI_API_KEY',
  'GOOGLE_GENERATIVE_AI_API_KEY',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
  'GH_TOKEN',
  'GITHUB_TOKEN',
];

export class SpawnOpenCodeServerLauncher implements OpenCodeServerLauncher {
  constructor(
    private readonly inspector: ProcessInspector,
    private readonly runner: CommandRunner = new SpawnCommandRunner(),
    private readonly environment: NodeJS.ProcessEnv = process.env,
  ) {}

  async probe(executable: string): Promise<string> {
    const result = await this.runner.run({
      executable,
      args: ['--version'],
      env: safeChildEnvironment(this.environment),
      timeoutMs: 5_000,
      maxOutputBytes: 32_768,
    });
    return result.stdout.trim().slice(0, 128) || 'unknown';
  }

  launch(input: { executable: string; cwd: string; home: string; password: string }): Promise<OwnedServerProcess> {
    const additions: Record<string, string | undefined> = {
      FM_HOME: input.home,
      FM_ROOT_OVERRIDE: input.cwd,
      OPENCODE_SERVER_PASSWORD: input.password,
    };
    for (const name of HARNESS_SECRET_ALLOWLIST) additions[name] = this.environment[name];
    const env = safeChildEnvironment(this.environment, additions);

    return new Promise((resolve, reject) => {
      const child = spawn(
        input.executable,
        ['serve', '--hostname', '127.0.0.1', '--port', '0'],
        {
          cwd: input.cwd,
          env,
          detached: true,
          shell: false,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );
      let output = '';
      let settled = false;
      const finishError = (message: string): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        child.kill('SIGTERM');
        reject(new Error(message));
      };
      const inspectOutput = async (chunk: Buffer): Promise<void> => {
        if (settled) return;
        output += chunk.toString('utf8');
        if (Buffer.byteLength(output) > 65_536) {
          finishError('OpenCode startup output exceeded the safe limit.');
          return;
        }
        const match = /opencode server listening[^\r\n]*(https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+)/iu.exec(output);
        if (!match?.[1] || !child.pid) return;
        let url: URL;
        try {
          url = new URL(match[1]);
        } catch {
          finishError('OpenCode reported an invalid server address.');
          return;
        }
        if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
          finishError('OpenCode did not bind to loopback.');
          return;
        }
        const identity = await this.inspector.inspect(child.pid);
        if (identity.state !== 'live') {
          finishError('OpenCode process identity could not be established.');
          return;
        }
        settled = true;
        clearTimeout(timer);
        child.unref();
        let closed = false;
        resolve({
          pid: child.pid,
          startToken: identity.startToken,
          executable: input.executable,
          url: url.toString().replace(/\/$/u, ''),
          close: () => {
            if (closed) return;
            closed = true;
            child.kill('SIGTERM');
          },
        });
      };
      child.stdout.on('data', (chunk: Buffer) => void inspectOutput(chunk));
      child.stderr.on('data', (chunk: Buffer) => {
        if (settled) return;
        output += chunk.toString('utf8');
        if (Buffer.byteLength(output) > 65_536) finishError('OpenCode startup output exceeded the safe limit.');
      });
      child.once('error', () => finishError('The configured OpenCode executable could not be started.'));
      child.once('exit', () => finishError('OpenCode exited before its loopback server was ready.'));
      const timer = setTimeout(() => finishError('OpenCode did not start its loopback server in time.'), 15_000);
      timer.unref();
    });
  }
}

class ProtocolError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

type ProtocolMessage = Record<string, unknown> & { id: string; type: string; time: { created: number } };

class OpenCodeProtocolClient {
  constructor(
    private readonly endpoint: string,
    private readonly password: string,
    private readonly timeoutMs: number,
  ) {
    const url = new URL(endpoint);
    if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || url.username || url.password) {
      throw new Error('OpenCode endpoint is not a credential-free loopback URL.');
    }
  }

  async health(): Promise<string> {
    const global = healthSchema.parse(await this.json('/global/health'));
    healthSchema.parse(await this.json('/api/health'));
    return global.version ?? 'unknown';
  }

  async createSession(input: { id: string; directory: string; profile: string | null; model: string | null }): Promise<string> {
    const body: Record<string, unknown> = { id: input.id, location: { directory: input.directory } };
    if (input.profile) body.agent = input.profile;
    if (input.model) {
      const separator = input.model.indexOf('/');
      if (separator > 0 && separator < input.model.length - 1) {
        body.model = { providerID: input.model.slice(0, separator), id: input.model.slice(separator + 1) };
      }
    }
    const raw = await this.json('/api/session', { method: 'POST', body: JSON.stringify(body) });
    return sessionSchema.parse(objectValue(raw)?.data ?? raw).id;
  }

  async getSession(sessionId: string): Promise<z.infer<typeof sessionSchema>> {
    const raw = await this.json(`/api/session/${encodeURIComponent(sessionId)}`);
    return sessionSchema.parse(objectValue(raw)?.data ?? raw);
  }

  async status(sessionId: string): Promise<ConversationView['sessionState']> {
    const raw = objectValue(await this.json('/api/session/active'));
    const active = objectValue(raw?.data);
    return objectValue(active?.[sessionId])?.type === 'running' ? 'busy' : 'idle';
  }

  async messages(sessionId: string): Promise<ProtocolMessage[]> {
    const messages: ProtocolMessage[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 20; page += 1) {
      const query = new URLSearchParams({ limit: '200' });
      if (cursor) query.set('cursor', cursor);
      else query.set('order', 'desc');
      const raw = objectValue(await this.json(`/api/session/${encodeURIComponent(sessionId)}/message?${query}`));
      const data = raw?.data;
      if (!Array.isArray(data)) throw new ProtocolError(500, 'OpenCode returned an invalid message list.');
      for (const item of data) {
        const parsed = protocolMessage(item);
        if (parsed) messages.push(parsed);
      }
      const next = objectValue(raw?.cursor)?.next;
      if (typeof next !== 'string' || !next) break;
      cursor = next;
    }
    return messages;
  }

  async prompt(sessionId: string, messageId: string, text: string): Promise<void> {
    await this.json(`/api/session/${encodeURIComponent(sessionId)}/prompt`, {
      method: 'POST',
      body: JSON.stringify({ id: messageId, prompt: { text, files: [], agents: [] }, delivery: 'steer', resume: true }),
    });
  }

  async interrupt(sessionId: string): Promise<void> {
    await this.empty(`/api/session/${encodeURIComponent(sessionId)}/interrupt`, { method: 'POST' });
  }

  async openEvents(
    onEvent: (event: unknown) => void,
    onDisconnect: () => void,
  ): Promise<() => void> {
    const controller = new AbortController();
    const response = await fetch(new URL('/api/event', this.endpoint), {
      headers: this.headers(),
      signal: controller.signal,
    });
    if (!response.ok || !response.body) {
      controller.abort();
      throw new ProtocolError(response.status, 'OpenCode structured events are unavailable.');
    }
    void this.consumeEvents(response.body, controller.signal, onEvent).then(onDisconnect, (error: unknown) => {
      if (!controller.signal.aborted) onDisconnect();
      void error;
    });
    return () => controller.abort();
  }

  private async consumeEvents(
    body: ReadableStream<Uint8Array>,
    signal: AbortSignal,
    onEvent: (event: unknown) => void,
  ): Promise<void> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      while (!signal.aborted) {
        const next = await reader.read();
        if (next.done) break;
        buffer += decoder.decode(next.value, { stream: true });
        if (Buffer.byteLength(buffer) > 1_048_576) throw new Error('SSE frame exceeded the safe limit.');
        let boundary = /\r?\n\r?\n/u.exec(buffer);
        while (boundary?.index !== undefined) {
          const frame = buffer.slice(0, boundary.index).replace(/\r/gu, '');
          buffer = buffer.slice(boundary.index + boundary[0].length);
          const data = frame
            .split('\n')
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).trimStart())
            .join('\n');
          if (data) {
            try {
              onEvent(JSON.parse(data) as unknown);
            } catch {
              // Invalid event frames are ignored; message reconciliation remains authoritative.
            }
          }
          boundary = /\r?\n\r?\n/u.exec(buffer);
        }
      }
    } finally {
      reader.releaseLock();
    }
  }

  private headers(): HeadersInit {
    return {
      Accept: 'application/json',
      Authorization: `Basic ${Buffer.from(`opencode:${this.password}`).toString('base64')}`,
      'Content-Type': 'application/json',
    };
  }

  private async json(pathname: string, init: RequestInit = {}): Promise<unknown> {
    const bytes = await this.requestBytes(pathname, init, 4_194_304);
    try {
      return JSON.parse(bytes.toString('utf8')) as unknown;
    } catch {
      throw new ProtocolError(500, 'OpenCode returned invalid JSON.');
    }
  }

  private async empty(pathname: string, init: RequestInit): Promise<void> {
    await this.requestBytes(pathname, init, 0);
  }

  private async requestBytes(pathname: string, init: RequestInit, maximumBytes: number): Promise<Buffer> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    timer.unref();
    try {
      const response = await fetch(new URL(pathname, this.endpoint), {
        ...init,
        headers: { ...this.headers(), ...(init.headers ?? {}) },
        signal: controller.signal,
      });
      if (!response.ok) {
        controller.abort();
        throw new ProtocolError(response.status, `OpenCode request failed with HTTP ${response.status}.`);
      }
      if (maximumBytes === 0 || !response.body) {
        controller.abort();
        return Buffer.alloc(0);
      }
      const declaredLength = Number(response.headers.get('content-length') ?? 0);
      if (declaredLength > maximumBytes) throw new ProtocolError(500, 'OpenCode response exceeded the safe limit.');
      const reader = response.body.getReader();
      const chunks: Buffer[] = [];
      let bytes = 0;
      try {
        while (true) {
          const next = await reader.read();
          if (next.done) break;
          bytes += next.value.length;
          if (bytes > maximumBytes) {
            controller.abort();
            throw new ProtocolError(500, 'OpenCode response exceeded the safe limit.');
          }
          chunks.push(Buffer.from(next.value));
        }
      } finally {
        reader.releaseLock();
      }
      return Buffer.concat(chunks);
    } finally {
      clearTimeout(timer);
    }
  }
}

function objectValue(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function protocolMessage(value: unknown): ProtocolMessage | undefined {
  const raw = objectValue(value);
  const time = objectValue(raw?.time);
  return typeof raw?.id === 'string' && typeof raw.type === 'string' && typeof time?.created === 'number'
    ? (raw as ProtocolMessage)
    : undefined;
}

function messageIdFor(sessionId: string, commandId: string): string {
  return `msg_${createHash('sha256').update(`${sessionId}\0${commandId}`).digest('hex').slice(0, 40)}`;
}

function supportedOpenCodeVersion(raw: string): boolean {
  const match = /(?:^|\s)v?(\d+)\.(\d+)\.(\d+)(?:\s|$)/u.exec(raw.trim());
  if (!match?.[1] || !match[2] || !match[3]) return false;
  const [major, minor, patch] = [Number(match[1]), Number(match[2]), Number(match[3])];
  return major === 1 && (minor > 18 || (minor === 18 && patch >= 3));
}

export class OpenCodePrimarySessionAdapter implements PrimarySessionAdapter {
  private readonly listeners = new Set<(conversation: ConversationView) => void>();
  private readonly diagnosticsRing: string[] = [];
  private readonly ownership: HomeOwnershipLock;
  private readonly inspector: ProcessInspector;
  private readonly launcher: OpenCodeServerLauncher;
  private ledger: CommandLedger = { schema: 'qd.primary-command-ledger.v1', records: {} };
  private manifest: PrimaryManifest | undefined;
  private client: OpenCodeProtocolClient | undefined;
  private conversation: ConversationView | undefined;
  private ownedServer: OwnedServerProcess | undefined;
  private stopEvents: (() => void) | undefined;
  private eventRetryTimer: NodeJS.Timeout | undefined;
  private reconcileInFlight: Promise<ConversationView> | undefined;
  private reconcileQueued = false;
  private startInFlight: Promise<PrimaryConnectionResult> | undefined;
  private disposed = false;
  private ownershipAcquired = false;
  private observedSessionState: ConversationView['sessionState'] | undefined;
  private readonly redactor: Redactor;

  constructor(
    private readonly installation: ValidatedInstallation,
    private readonly settings: ProductionSettings,
    private readonly store: AtomicJsonStore,
    private readonly credentialStore: CredentialStore,
    options: {
      inspector?: ProcessInspector;
      launcher?: OpenCodeServerLauncher;
      requestTimeoutMs?: number;
      redactor?: Redactor;
    } = {},
  ) {
    this.inspector = options.inspector ?? new SystemProcessInspector();
    this.launcher = options.launcher ?? new SpawnOpenCodeServerLauncher(this.inspector);
    this.ownership = new HomeOwnershipLock(store.getRoot(), installation.home);
    this.requestTimeoutMs = options.requestTimeoutMs ?? 10_000;
    this.redactor = options.redactor ?? new Redactor({ privatePaths: [installation.home, installation.codeRoot] });
  }

  private readonly requestTimeoutMs: number;

  async probe(): Promise<{ version: string; capabilities: PrimaryCapability[] }> {
    if (this.settings.preferredHarness !== 'opencode' || !this.settings.executablePath) {
      throw new Error('Quarterdeck production sessions currently require a configured OpenCode executable.');
    }
    const version = await this.launcher.probe(this.settings.executablePath);
    if (!supportedOpenCodeVersion(version)) {
      throw new Error('Quarterdeck requires a verified OpenCode 1.x version at or above 1.18.3.');
    }
    this.recordDiagnostic(`capability-probe version=${version}`);
    return { version, capabilities: [...CAPABILITIES] };
  }

  start(): Promise<PrimaryConnectionResult> {
    if (this.startInFlight) return this.startInFlight;
    this.startInFlight = this.startNew().finally(() => {
      this.startInFlight = undefined;
    });
    return this.startInFlight;
  }

  async attach(sessionId: string): Promise<PrimaryConnectionResult> {
    if (!(await this.acquireOwnership())) return { state: 'observed-only', reason: 'ownership-ambiguous' };
    await this.loadLedger();
    const manifest = await this.store.read('primary-session.v1.json', primaryManifestSchema);
    if (!manifest || manifest.sessionId !== sessionId || manifest.home !== this.installation.home) return { state: 'not-found' };
    const processState = await this.inspector.inspect(manifest.pid);
    if (!processMatches(processState, manifest)) {
      return processState.state === 'absent'
        ? { state: 'not-found' }
        : { state: 'observed-only', reason: 'ownership-ambiguous' };
    }
    const external = await observeFirstmatePrimary(this.installation.home, this.inspector);
    if (external.state === 'ambiguous') return { state: 'observed-only', reason: 'ownership-ambiguous' };
    if (external.state === 'live' && external.pid !== manifest.pid) {
      return { state: 'observed-only', reason: 'external-primary' };
    }
    return this.connectManifest(manifest);
  }

  async reconnect(): Promise<PrimaryConnectionResult> {
    if (!(await this.acquireOwnership())) return { state: 'observed-only', reason: 'ownership-ambiguous' };
    await this.loadLedger();
    const manifest = await this.store.read('primary-session.v1.json', primaryManifestSchema);
    if (!manifest || manifest.home !== this.installation.home || manifest.codeRoot !== this.installation.codeRoot) {
      return { state: 'not-found' };
    }
    const processState = await this.inspector.inspect(manifest.pid);
    if (processState.state === 'absent') return { state: 'not-found' };
    if (!processMatches(processState, manifest)) return { state: 'observed-only', reason: 'ownership-ambiguous' };
    const external = await observeFirstmatePrimary(this.installation.home, this.inspector);
    if (external.state === 'ambiguous') return { state: 'observed-only', reason: 'ownership-ambiguous' };
    if (external.state === 'live' && external.pid !== manifest.pid) {
      return { state: 'observed-only', reason: 'external-primary' };
    }
    if (!manifest.sessionId) return { state: 'recovering', message: 'The recorded primary is still initializing.' };
    return this.connectManifest(manifest);
  }

  subscribe(listener: (conversation: ConversationView) => void): () => void {
    this.listeners.add(listener);
    if (this.conversation) listener(structuredClone(this.conversation));
    return () => this.listeners.delete(listener);
  }

  async sendCaptainMessage(input: SendMessageInput): Promise<CommandReceipt> {
    const existing = this.ledger.records[input.commandId];
    if (existing) return this.receiptForExisting(input.commandId, existing);
    if (!this.client || !this.manifest?.sessionId) return this.disconnectedReceipt(input.commandId);
    const messageId = messageIdFor(this.manifest.sessionId, input.commandId);
    this.ledger.records[input.commandId] = { kind: 'send', status: 'dispatching', messageId };
    await this.persistLedger();
    try {
      await this.client.prompt(this.manifest.sessionId, messageId, input.text);
      this.ledger.records[input.commandId] = { kind: 'send', status: 'acknowledged', messageId };
      await this.persistLedger();
      await this.reconcile();
      return { status: 'accepted', commandId: input.commandId };
    } catch (error) {
      try {
        const messages = await this.client.messages(this.manifest.sessionId);
        if (messages.some((message) => message.id === messageId)) {
          this.ledger.records[input.commandId] = { kind: 'send', status: 'acknowledged', messageId };
          await this.persistLedger();
          await this.reconcile();
          return { status: 'accepted', commandId: input.commandId };
        }
      } catch {
        // Preserve the uncertain outcome when reconciliation is also unavailable.
      }
      const rejected = error instanceof ProtocolError && error.status >= 400 && error.status < 500 && error.status !== 408;
      this.ledger.records[input.commandId] = { kind: 'send', status: rejected ? 'rejected' : 'outcome-unknown', messageId };
      await this.persistLedger();
      return rejected
        ? {
            status: 'rejected',
            commandId: input.commandId,
            error: { code: 'invalid-input', message: 'OpenCode rejected that message.', retryable: false },
          }
        : {
            status: 'outcome-unknown',
            commandId: input.commandId,
            error: {
              code: 'delivery-unknown',
              message: 'Message delivery could not be confirmed. Quarterdeck will not resend it automatically.',
              retryable: true,
            },
          };
    }
  }

  async interrupt(input: InterruptInput): Promise<CommandReceipt> {
    const existing = this.ledger.records[input.commandId];
    if (existing) return this.receiptForExisting(input.commandId, existing);
    if (!this.client || !this.manifest?.sessionId) return this.disconnectedReceipt(input.commandId);
    this.ledger.records[input.commandId] = { kind: 'interrupt', status: 'dispatching' };
    await this.persistLedger();
    try {
      await this.client.interrupt(this.manifest.sessionId);
      this.ledger.records[input.commandId] = { kind: 'interrupt', status: 'acknowledged' };
      await this.persistLedger();
      await this.reconcile();
      return { status: 'accepted', commandId: input.commandId };
    } catch {
      this.ledger.records[input.commandId] = { kind: 'interrupt', status: 'outcome-unknown' };
      await this.persistLedger();
      return {
        status: 'outcome-unknown',
        commandId: input.commandId,
        error: {
          code: 'delivery-unknown',
          message: 'OpenCode did not confirm the interrupt request.',
          retryable: true,
        },
      };
    }
  }

  async terminate(): Promise<boolean> {
    if (!(await this.acquireOwnership())) return false;
    const manifest = this.manifest ?? (await this.store.read('primary-session.v1.json', primaryManifestSchema));
    if (!manifest) return false;
    const processState = await this.inspector.inspect(manifest.pid);
    if (!processMatches(processState, manifest)) return false;
    if (this.ownedServer) this.ownedServer.close();
    else process.kill(manifest.pid, 'SIGTERM');
    this.stopEvents?.();
    this.client = undefined;
    return true;
  }

  diagnostics(): { state: string; entries: string[] } {
    return {
      state: this.client ? 'connected' : this.manifest ? 'recorded' : 'disconnected',
      entries: [...this.diagnosticsRing],
    };
  }

  dispose(): void {
    this.disposed = true;
    this.stopEvents?.();
    this.stopEvents = undefined;
    if (this.eventRetryTimer) clearTimeout(this.eventRetryTimer);
    this.listeners.clear();
    this.ownership.release();
  }

  private async startNew(): Promise<PrimaryConnectionResult> {
    if (!(await this.acquireOwnership())) return { state: 'observed-only', reason: 'ownership-ambiguous' };
    await this.loadLedger();
    if (this.settings.preferredHarness !== 'opencode' || !this.settings.executablePath) {
      return { state: 'recovering', message: 'A supported OpenCode executable is not configured.' };
    }
    const recorded = await this.store.read('primary-session.v1.json', primaryManifestSchema);
    if (recorded) {
      const recordedProcess = await this.inspector.inspect(recorded.pid);
      if (recordedProcess.state !== 'absent') {
        return recordedProcess.state === 'ambiguous' || !processMatches(recordedProcess, recorded)
          ? { state: 'observed-only', reason: 'ownership-ambiguous' }
          : { state: 'recovering', message: 'A recorded Quarterdeck primary already exists; reconnect it explicitly.' };
      }
    }
    const external = await observeFirstmatePrimary(this.installation.home, this.inspector);
    if (external.state === 'ambiguous') return { state: 'observed-only', reason: 'ownership-ambiguous' };
    if (external.state === 'live') return { state: 'observed-only', reason: 'external-primary' };

    await this.probe();
    const credential = await this.credentialStore.create();
    const server = await this.launcher.launch({
      executable: this.settings.executablePath,
      cwd: this.installation.codeRoot,
      home: this.installation.home,
      password: credential.secret,
    });
    this.ownedServer = server;
    const externalAfterLaunch = await observeFirstmatePrimary(this.installation.home, this.inspector);
    if (externalAfterLaunch.state !== 'absent' && !(externalAfterLaunch.state === 'live' && externalAfterLaunch.pid === server.pid)) {
      server.close();
      this.ownedServer = undefined;
      return {
        state: 'observed-only',
        reason: externalAfterLaunch.state === 'live' ? 'external-primary' : 'ownership-ambiguous',
      };
    }
    const sessionId = `ses_${randomBytes(16).toString('hex')}`;
    const manifest: PrimaryManifest = {
      schema: 'qd.primary-session.v1',
      homeHash: createHash('sha256').update(this.installation.home).digest('hex'),
      generation: randomUUID(),
      sessionId,
      pid: server.pid,
      startToken: server.startToken,
      executable: this.settings.executablePath,
      endpoint: server.url,
      credentialRef: credential.ref,
      codeRoot: this.installation.codeRoot,
      home: this.installation.home,
      createdAt: new Date().toISOString(),
    };
    this.manifest = manifest;
    await this.store.write('primary-session.v1.json', manifest, primaryManifestSchema);
    const client = new OpenCodeProtocolClient(server.url, credential.secret, this.requestTimeoutMs);
    try {
      await client.health();
      const createdSessionId = await client.createSession({
        id: sessionId,
        directory: this.installation.codeRoot,
        profile: this.settings.defaultProfile,
        model: this.settings.defaultModel,
      });
      if (createdSessionId !== sessionId) throw new Error('OpenCode did not preserve the requested session identity.');
      await this.store.write('primary-session.v1.json', manifest, primaryManifestSchema);
      return await this.connectClient(manifest, client);
    } catch {
      this.recordDiagnostic('primary-start recovering-after-server-launch');
      return { state: 'recovering', message: 'OpenCode started, but its structured session is not ready.' };
    }
  }

  private async connectManifest(manifest: PrimaryManifest): Promise<PrimaryConnectionResult> {
    if (!manifest.sessionId) return { state: 'recovering', message: 'The recorded primary has no completed session yet.' };
    const secret = await this.credentialStore.read(manifest.credentialRef);
    if (!secret) return { state: 'recovering', message: 'The local OpenCode credential is unavailable.' };
    const client = new OpenCodeProtocolClient(manifest.endpoint, secret, this.requestTimeoutMs);
    try {
      await client.health();
      try {
        await client.getSession(manifest.sessionId);
      } catch (error) {
        if (!(error instanceof ProtocolError) || error.status !== 404) throw error;
        const createdSessionId = await client.createSession({
          id: manifest.sessionId,
          directory: this.installation.codeRoot,
          profile: this.settings.defaultProfile,
          model: this.settings.defaultModel,
        });
        if (createdSessionId !== manifest.sessionId) throw new Error('OpenCode returned a different session identity.');
      }
      return await this.connectClient(manifest, client);
    } catch {
      this.manifest = manifest;
      return { state: 'recovering', message: 'The recorded OpenCode process is live but its API is unavailable.' };
    }
  }

  private async connectClient(manifest: PrimaryManifest, client: OpenCodeProtocolClient): Promise<PrimaryConnectionResult> {
    if (!manifest.sessionId) return { state: 'recovering', message: 'The primary session is still being created.' };
    const session = await client.getSession(manifest.sessionId);
    if (path.resolve(session.location.directory) !== this.installation.codeRoot) {
      return { state: 'observed-only', reason: 'ownership-ambiguous' };
    }
    this.manifest = manifest;
    this.client = client;
    this.observedSessionState = undefined;
    try {
      await this.startEventObservation();
      const conversation = await this.reconcile();
      await this.reconcile();
      this.recordDiagnostic('connection-reconciled');
      return { state: 'connected', conversation, capabilities: [...CAPABILITIES] };
    } catch (error) {
      this.stopEvents?.();
      this.stopEvents = undefined;
      this.client = undefined;
      throw error;
    }
  }

  private async startEventObservation(): Promise<void> {
    this.stopEvents?.();
    if (!this.client) return;
    this.stopEvents = await this.client.openEvents(
      (event) => this.handleEvent(event),
      () => {
        if (this.disposed) return;
        this.observedSessionState = undefined;
        this.recordDiagnostic('structured-event-stream-disconnected');
        this.eventRetryTimer = setTimeout(() => void this.restartEvents(), 1_000);
        this.eventRetryTimer.unref();
      },
    );
  }

  private async restartEvents(): Promise<void> {
    if (this.disposed || !this.client) return;
    try {
      this.observedSessionState = undefined;
      await this.startEventObservation();
      await this.reconcile();
    } catch {
      if (!this.disposed) {
        this.eventRetryTimer = setTimeout(() => void this.restartEvents(), 2_000);
        this.eventRetryTimer.unref();
      }
    }
  }

  private readonly seenEventIds = new Set<string>();

  private handleEvent(event: unknown): void {
    const raw = objectValue(event);
    const id = raw?.id;
    if (typeof id === 'string') {
      if (this.seenEventIds.has(id)) return;
      this.seenEventIds.add(id);
      if (this.seenEventIds.size > 2_000) this.seenEventIds.delete(this.seenEventIds.values().next().value!);
    }
    const sessionId = eventSessionId(raw);
    if (!this.manifest?.sessionId || sessionId !== this.manifest.sessionId) return;
    const eventState = sessionStateFromEvent(raw);
    if (eventState) this.observedSessionState = eventState;
    this.reconcileQueued = true;
    if (!this.reconcileInFlight) {
      void this.reconcile().catch(() => this.recordDiagnostic('event-reconciliation-failed'));
    }
  }

  private reconcile(): Promise<ConversationView> {
    this.reconcileQueued = true;
    if (this.reconcileInFlight) return this.reconcileInFlight;
    this.reconcileInFlight = this.reconcileLoop().finally(() => {
      this.reconcileInFlight = undefined;
    });
    return this.reconcileInFlight;
  }

  private async reconcileLoop(): Promise<ConversationView> {
    while (this.reconcileQueued) {
      this.reconcileQueued = false;
      if (!this.client || !this.manifest?.sessionId) throw new Error('Primary session is disconnected.');
      const [status, messages] = await Promise.all([
        this.client.status(this.manifest.sessionId),
        this.client.messages(this.manifest.sessionId),
      ]);
      let ledgerChanged = false;
      const messageIds = new Set(messages.map((message) => message.id));
      for (const record of Object.values(this.ledger.records)) {
        if (
          record.kind === 'send' &&
          record.messageId &&
          record.status === 'outcome-unknown' &&
          messageIds.has(record.messageId)
        ) {
          record.status = 'acknowledged';
          ledgerChanged = true;
        }
      }
      if (ledgerChanged) await this.persistLedger();
      const next: ConversationView = {
        conversationId: this.manifest.sessionId,
        sessionState: this.observedSessionState ?? status,
        messages: messages
          .map((message) => this.toConversationMessage(message))
          .filter((message): message is ConversationMessage => Boolean(message))
          .sort((left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt)),
      };
      if (JSON.stringify(next) !== JSON.stringify(this.conversation)) {
        this.conversation = next;
        for (const listener of this.listeners) listener(structuredClone(next));
      }
    }
    return structuredClone(this.conversation!);
  }

  private toConversationMessage(message: ProtocolMessage): ConversationMessage | undefined {
    const createdAt = new Date(message.time.created).toISOString();
    if (message.type === 'user' && typeof message.text === 'string') {
      return {
        messageId: message.id,
        role: 'captain',
        status: 'complete',
        text: this.redactor.redactText(message.text, 32_000),
        createdAt,
      };
    }
    if (message.type === 'system' || message.type === 'synthetic') {
      const text = typeof message.text === 'string' ? message.text : '';
      return { messageId: message.id, role: 'system', status: 'complete', text: this.redactor.redactText(text, 32_000), createdAt };
    }
    if (message.type !== 'assistant') return undefined;
    const content = Array.isArray(message.content) ? message.content : [];
    const text = content
      .map((part) => objectValue(part))
      .filter((part) => part?.type === 'text' && typeof part.text === 'string')
      .map((part) => String(part!.text))
      .join('');
    const completed = typeof objectValue(message.time)?.completed === 'number' || typeof message.finish === 'string';
    return {
      messageId: message.id,
      role: 'firstmate',
      status: completed ? 'complete' : 'streaming',
      text: this.redactor.redactText(text, 256_000),
      createdAt,
    };
  }

  private receiptForExisting(commandId: string, record: z.infer<typeof commandRecordSchema>): CommandReceipt {
    if (record.status === 'acknowledged') return { status: 'accepted', commandId };
    if (record.status === 'rejected') {
      return {
        status: 'rejected',
        commandId,
        error: { code: 'invalid-input', message: 'OpenCode rejected that command.', retryable: false },
      };
    }
    return {
      status: 'outcome-unknown',
      commandId,
      error: {
        code: 'delivery-unknown',
        message: 'This command was already dispatched, but its outcome is not known. It was not sent again.',
        retryable: true,
      },
    };
  }

  private disconnectedReceipt(commandId: string): CommandReceipt {
    return {
      status: 'rejected',
      commandId,
      error: { code: 'disconnected', message: 'The owned OpenCode primary is not connected.', retryable: true },
    };
  }

  private async acquireOwnership(): Promise<boolean> {
    if (this.ownershipAcquired) return true;
    this.ownershipAcquired = await this.ownership.acquire();
    return this.ownershipAcquired;
  }

  private async loadLedger(): Promise<void> {
    this.ledger =
      (await this.store.read('primary-command-ledger.v1.json', commandLedgerSchema)) ?? {
        schema: 'qd.primary-command-ledger.v1',
        records: {},
      };
    let changed = false;
    for (const record of Object.values(this.ledger.records)) {
      if (record.status === 'dispatching') {
        record.status = 'outcome-unknown';
        changed = true;
      }
    }
    if (changed) await this.persistLedger();
  }

  private async persistLedger(): Promise<void> {
    const entries = Object.entries(this.ledger.records).slice(-2_000);
    this.ledger.records = Object.fromEntries(entries);
    await this.store.write('primary-command-ledger.v1.json', this.ledger, commandLedgerSchema);
  }

  private recordDiagnostic(message: string): void {
    this.diagnosticsRing.push(this.redactor.redactText(message, 512));
    if (this.diagnosticsRing.length > 100) this.diagnosticsRing.shift();
  }
}

function eventSessionId(event: Record<string, unknown> | undefined): string | undefined {
  const direct = event?.sessionID;
  if (typeof direct === 'string') return direct;
  const data = objectValue(event?.data);
  if (typeof data?.sessionID === 'string') return data.sessionID;
  const properties = objectValue(event?.properties);
  return typeof properties?.sessionID === 'string' ? properties.sessionID : undefined;
}

function sessionStateFromEvent(
  event: Record<string, unknown> | undefined,
): ConversationView['sessionState'] | undefined {
  if (event?.type === 'session.idle') return 'idle';
  if (event?.type === 'session.error') return 'error';
  if (event?.type !== 'session.status') return undefined;
  const status = objectValue(objectValue(event.data)?.status)?.type;
  if (status === 'busy') return 'busy';
  if (status === 'retry') return 'retrying';
  if (status === 'idle') return 'idle';
  return undefined;
}
