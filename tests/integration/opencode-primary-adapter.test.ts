import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AtomicJsonStore } from '../../src/main/persistence/atomic-store';
import {
  OpenCodePrimarySessionAdapter,
  SpawnOpenCodeServerLauncher,
  type CredentialStore,
  type OpenCodeServerLauncher,
  type OwnedServerProcess,
} from '../../src/main/integration/opencode-primary-session-adapter';
import type { ProcessInspector, ProcessObservation } from '../../src/main/integration/primary-ownership';
import { productionSettingsSchema } from '../../src/main/integration/settings';
import type { ValidatedInstallation } from '../../src/main/integration/installation';
import type { ConversationView } from '../../src/shared/contracts';

const roots: string[] = [];

class FixedCredentialStore implements CredentialStore {
  async create() {
    return { ref: 'fixture-credential', secret: 'fixture-server-password' };
  }

  async read(ref: string) {
    return ref === 'fixture-credential' ? 'fixture-server-password' : undefined;
  }
}

class FakeProcessInspector implements ProcessInspector {
  token = 'fixture-start-token';
  executable = '/fixture/bin/opencode';
  live = true;
  externalPid: number | undefined;

  async inspect(pid: number): Promise<ProcessObservation> {
    if (pid === this.externalPid) {
      return { state: 'live', pid, startToken: 'external-start-token', executable: '/other/opencode' };
    }
    return this.live && pid === 4242
      ? { state: 'live', pid, startToken: this.token, executable: this.executable }
      : { state: 'absent' };
  }
}

class FakeLauncher implements OpenCodeServerLauncher {
  probes = 0;
  launches = 0;
  password: string | undefined;

  constructor(private readonly endpoint: string) {}

  async probe(executable: string): Promise<string> {
    this.probes += 1;
    expect(executable).toBe('/fixture/bin/opencode');
    return '1.18.3';
  }

  async launch(input: { executable: string; cwd: string; home: string; password: string }): Promise<OwnedServerProcess> {
    this.launches += 1;
    this.password = input.password;
    return {
      pid: 4242,
      startToken: 'fixture-start-token',
      executable: input.executable,
      url: this.endpoint,
      close: () => undefined,
    };
  }
}

class FakeOpenCodeServer {
  sessionId = 'ses_fixture_primary';
  readonly messages: Array<Record<string, unknown>> = [];
  readonly prompts: Array<Record<string, unknown>> = [];
  interruptCount = 0;
  createCount = 0;
  destroyNextPromptAfterCommit = false;
  destroyCreateAfterCommit = false;
  failNextMessageList = false;
  oversizedMessageList = false;
  status: 'idle' | 'busy' | 'retry' = 'idle';
  private server: Server | undefined;
  private readonly eventClients = new Set<ServerResponse>();
  private created = 1_784_203_200_000;

  constructor(private readonly directory: string) {}

  async start(): Promise<string> {
    this.server = createServer((request, response) => void this.handle(request, response));
    await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', resolve));
    const address = this.server.address();
    if (!address || typeof address === 'string') throw new Error('fixture server did not bind TCP');
    return `http://127.0.0.1:${address.port}`;
  }

  addAssistant(id: string, text: string): void {
    this.messages.push({
      id,
      type: 'assistant',
      agent: 'firstmate',
      model: { providerID: 'fixture', id: 'model' },
      time: { created: this.created++, completed: this.created++ },
      content: [{ id: `${id}-text`, type: 'text', text }],
      finish: 'stop',
    });
  }

  emitSessionEvent(id = `event-${this.created}`): void {
    const frame = `data: ${JSON.stringify({ id, type: 'message.updated', data: { sessionID: this.sessionId } })}\n\n`;
    for (const client of this.eventClients) client.write(frame);
  }

  emitStatus(status: 'idle' | 'busy' | 'retry'): void {
    this.status = status;
    const frame = `data: ${JSON.stringify({
      id: `status-${status}-${this.created++}`,
      type: 'session.status',
      data: { sessionID: this.sessionId, status: { type: status } },
    })}\n\n`;
    for (const client of this.eventClients) client.write(frame);
  }

  emitFragmentedCrlfSessionEvent(id: string): void {
    const frame = `data: ${JSON.stringify({ id, type: 'message.updated', data: { sessionID: this.sessionId } })}\r\n\r\n`;
    const midpoint = Math.floor(frame.length / 2);
    for (const client of this.eventClients) {
      client.write(frame.slice(0, midpoint));
      client.write(frame.slice(midpoint));
    }
  }

  emitOversizedEvent(): void {
    const frame = `data: ${JSON.stringify({
      id: 'oversized-event',
      type: 'message.updated',
      data: { sessionID: this.sessionId, padding: 'x'.repeat(1_100_000) },
    })}\n\n`;
    for (const client of this.eventClients) client.write(frame);
  }

  async close(): Promise<void> {
    for (const client of this.eventClients) client.end();
    this.eventClients.clear();
    if (!this.server) return;
    await new Promise<void>((resolve) => this.server!.close(() => resolve()));
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.headers.authorization !== `Basic ${Buffer.from('opencode:fixture-server-password').toString('base64')}`) {
      this.send(response, 401, { message: 'unauthorized' });
      return;
    }
    const url = new URL(request.url ?? '/', 'http://fixture');
    if (request.method === 'GET' && url.pathname === '/global/health') {
      this.send(response, 200, { healthy: true, version: '1.18.3' });
      return;
    }
    if (request.method === 'GET' && url.pathname === '/api/health') {
      this.send(response, 200, { healthy: true });
      return;
    }
    if (request.method === 'GET' && url.pathname === '/api/event') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive', 'Cache-Control': 'no-cache' });
      response.flushHeaders();
      this.eventClients.add(response);
      request.once('close', () => this.eventClients.delete(response));
      return;
    }
    if (request.method === 'POST' && url.pathname === '/api/session') {
      const body = await this.body(request);
      expect(body).toMatchObject({ location: { directory: this.directory } });
      expect(body.id).toMatch(/^ses_/u);
      this.sessionId = String(body.id);
      this.createCount += 1;
      if (this.destroyCreateAfterCommit) {
        this.destroyCreateAfterCommit = false;
        request.socket.destroy();
        return;
      }
      this.send(response, 200, { data: this.session() });
      return;
    }
    if (request.method === 'GET' && url.pathname === `/api/session/${this.sessionId}`) {
      this.send(response, 200, { data: this.session() });
      return;
    }
    if (request.method === 'GET' && url.pathname === '/api/session/active') {
      this.send(response, 200, { data: this.status === 'idle' ? {} : { [this.sessionId]: { type: 'running' } } });
      return;
    }
    if (request.method === 'GET' && url.pathname === `/api/session/${this.sessionId}/message`) {
      expect(url.searchParams.get('limit')).toBe('200');
      if (!url.searchParams.has('cursor')) expect(url.searchParams.get('order')).toBe('desc');
      if (this.failNextMessageList) {
        this.failNextMessageList = false;
        this.send(response, 503, { message: 'fixture messages temporarily unavailable' });
        return;
      }
      if (this.oversizedMessageList) {
        this.oversizedMessageList = false;
        this.send(response, 200, { data: this.messages, cursor: {}, padding: 'x'.repeat(4_300_000) });
        return;
      }
      this.send(response, 200, { data: this.messages, cursor: {} });
      return;
    }
    if (request.method === 'POST' && url.pathname === `/api/session/${this.sessionId}/prompt`) {
      const body = await this.body(request);
      this.prompts.push(body);
      const id = String(body.id);
      const prompt = body.prompt as { text: string };
      this.messages.push({ id, type: 'user', time: { created: this.created++ }, text: prompt.text });
      if (!this.destroyNextPromptAfterCommit) this.addAssistant(`assistant-${this.prompts.length}`, `Structured output ${this.prompts.length}`);
      if (this.destroyNextPromptAfterCommit) {
        this.destroyNextPromptAfterCommit = false;
        request.socket.destroy();
        return;
      }
      this.send(response, 200, {
        data: { admittedSeq: this.prompts.length, id, sessionID: this.sessionId, prompt: body.prompt, delivery: 'steer', timeCreated: this.created++ },
      });
      return;
    }
    if (request.method === 'POST' && url.pathname === `/api/session/${this.sessionId}/interrupt`) {
      this.interruptCount += 1;
      response.writeHead(204);
      response.end();
      return;
    }
    this.send(response, 404, { message: 'not found' });
  }

  private session() {
    return {
      id: this.sessionId,
      projectID: 'fixture-project',
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: this.created, updated: this.created },
      title: 'Quarterdeck primary',
      location: { directory: this.directory },
    };
  }

  private async body(request: IncomingMessage): Promise<Record<string, unknown>> {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
  }

  private send(response: ServerResponse, status: number, value: unknown): void {
    response.writeHead(status, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(value));
  }
}

async function world() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'quarterdeck-primary-'));
  roots.push(root);
  const codeRoot = path.join(root, 'firstmate-code');
  const home = path.join(root, 'firstmate-home');
  await mkdir(codeRoot, { recursive: true });
  for (const child of ['state', 'data', 'config', 'projects']) await mkdir(path.join(home, child), { recursive: true });
  const installation: ValidatedInstallation = {
    codeRoot,
    home,
    projectsDirectory: path.join(home, 'projects'),
    snapshotExecutable: path.join(codeRoot, 'bin', 'fm-fleet-snapshot.sh'),
  };
  const settings = productionSettingsSchema.parse({
    schema: 'qd.production-settings.v1',
    firstmateCodeRoot: codeRoot,
    firstmateHome: home,
    projectsDirectory: path.join(home, 'projects'),
    preferredHarness: 'opencode',
    executablePath: '/fixture/bin/opencode',
    defaultModel: 'fixture/model',
    defaultProfile: 'firstmate',
    runtimeBackend: 'firstmate',
    cmux: { integration: 'disabled', executablePath: null, useAmbientPassword: false },
    notifications: {
      enabled: true,
      captainInput: true,
      taskCompletion: true,
      taskFailure: true,
      longTurnCompletion: true,
      hideDetail: false,
    },
    completedTaskVisibility: 'recent',
    logLevel: 'info',
    theme: 'system',
    textSize: 'default',
  });
  return { root, installation, settings, store: new AtomicJsonStore(path.join(root, 'app-data')) };
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('OpenCodePrimarySessionAdapter', () => {
  it('bounds startup output and terminates a fake executable before accepting a server', async () => {
    const fixture = await world();
    const executable = path.join(fixture.root, 'oversized-fake-opencode');
    await writeFile(
      executable,
      '#!/usr/bin/env node\nprocess.stdout.write("x".repeat(70000));\nsetInterval(() => undefined, 1000);\n',
      { mode: 0o700 },
    );
    const launcher = new SpawnOpenCodeServerLauncher(new FakeProcessInspector());
    await expect(
      launcher.launch({
        executable,
        cwd: fixture.installation.codeRoot,
        home: fixture.installation.home,
        password: 'must-not-be-logged',
      }),
    ).rejects.toThrow('safe limit');
  });

  it('starts one exact session, reconciles structured output, sends idempotently, interrupts natively, and reconnects without duplication', async () => {
    const fixture = await world();
    await fixture.store.initialize();
    const server = new FakeOpenCodeServer(fixture.installation.codeRoot);
    const endpoint = await server.start();
    const inspector = new FakeProcessInspector();
    const launcher = new FakeLauncher(endpoint);
    const credentials = new FixedCredentialStore();
    const adapter = new OpenCodePrimarySessionAdapter(
      fixture.installation,
      fixture.settings,
      fixture.store,
      credentials,
      { inspector, launcher, requestTimeoutMs: 200 },
    );
    try {
      await expect(adapter.probe()).resolves.toMatchObject({ version: '1.18.3' });
      const started = await adapter.start();
      expect(started.state).toBe('connected');
      expect(launcher.launches).toBe(1);
      expect(server.createCount).toBe(1);

      const conversations: ConversationView[] = [];
      adapter.subscribe((conversation) => conversations.push(conversation));
      server.emitStatus('busy');
      await vi.waitFor(() => expect(conversations.at(-1)?.sessionState).toBe('busy'));
      server.emitStatus('idle');
      await vi.waitFor(() => expect(conversations.at(-1)?.sessionState).toBe('idle'));
      const input = { commandId: 'captain-command-1', text: 'Investigate the fixture and return evidence.' };
      await expect(adapter.sendCaptainMessage(input)).resolves.toEqual({ status: 'accepted', commandId: input.commandId });
      await expect(adapter.sendCaptainMessage(input)).resolves.toEqual({ status: 'accepted', commandId: input.commandId });
      expect(server.prompts).toHaveLength(1);
      expect(server.prompts[0]?.id).toMatch(/^msg_/u);
      expect(conversations.at(-1)?.messages.some((message) => message.text === 'Structured output 1')).toBe(true);

      server.destroyNextPromptAfterCommit = true;
      const uncertainButReconciled = await adapter.sendCaptainMessage({
        commandId: 'captain-command-2',
        text: 'Commit this before the fake transport drops.',
      });
      expect(uncertainButReconciled.status).toBe('accepted');
      expect(server.prompts).toHaveLength(2);

      server.destroyNextPromptAfterCommit = true;
      server.failNextMessageList = true;
      const delayedReconciliationInput = {
        commandId: 'captain-command-3',
        text: 'Commit this while both transport and immediate reconciliation fail.',
      };
      expect((await adapter.sendCaptainMessage(delayedReconciliationInput)).status).toBe('outcome-unknown');
      expect(server.prompts).toHaveLength(3);
      expect((await adapter.reconnect()).state).toBe('connected');
      expect(await adapter.sendCaptainMessage(delayedReconciliationInput)).toEqual({
        status: 'accepted',
        commandId: delayedReconciliationInput.commandId,
      });
      expect(server.prompts).toHaveLength(3);

      await expect(adapter.interrupt({ commandId: 'interrupt-1' })).resolves.toEqual({
        status: 'accepted',
        commandId: 'interrupt-1',
      });
      expect(server.interruptCount).toBe(1);

      server.addAssistant('assistant-event', 'Arrived through exact-session SSE reconciliation');
      server.emitFragmentedCrlfSessionEvent('event-assistant');
      await vi.waitFor(() =>
        expect(conversations.at(-1)?.messages.some((message) => message.messageId === 'assistant-event')).toBe(true),
      );
      server.emitOversizedEvent();
      await vi.waitFor(() =>
        expect(adapter.diagnostics().entries).toContain('structured-event-stream-disconnected'),
      );
      server.oversizedMessageList = true;
      await expect(adapter.reconnect()).resolves.toMatchObject({ state: 'recovering' });

      adapter.dispose();
      const crashWindowInput = { commandId: 'captain-command-crash-window', text: 'Already committed before crash.' };
      const crashMessageId = `msg_${createHash('sha256')
        .update(`${server.sessionId}\0${crashWindowInput.commandId}`)
        .digest('hex')
        .slice(0, 40)}`;
      server.messages.push({ id: crashMessageId, type: 'user', time: { created: Date.now() }, text: crashWindowInput.text });
      const ledgerPath = path.join(fixture.store.getRoot(), 'primary-command-ledger.v1.json');
      const ledger = JSON.parse(await readFile(ledgerPath, 'utf8')) as {
        records: Record<string, { kind: 'send'; status: 'dispatching'; messageId: string }>;
      };
      ledger.records[crashWindowInput.commandId] = { kind: 'send', status: 'dispatching', messageId: crashMessageId };
      await writeFile(ledgerPath, `${JSON.stringify(ledger)}\n`, { mode: 0o600 });
      const restarted = new OpenCodePrimarySessionAdapter(
        fixture.installation,
        fixture.settings,
        fixture.store,
        credentials,
        { inspector, launcher, requestTimeoutMs: 200 },
      );
      try {
        const explicitStart = await restarted.start();
        expect(explicitStart.state).toBe('recovering');
        expect(await restarted.attach('ses_wrong')).toEqual({ state: 'not-found' });
        expect((await restarted.attach(server.sessionId)).state).toBe('connected');
        const reconnected = await restarted.reconnect();
        expect(reconnected.state).toBe('connected');
        expect(launcher.launches).toBe(1);
        expect(server.createCount).toBe(1);
        expect(server.prompts).toHaveLength(3);
        await expect(restarted.sendCaptainMessage(input)).resolves.toEqual({
          status: 'accepted',
          commandId: input.commandId,
        });
        expect(server.prompts).toHaveLength(3);
        await expect(restarted.sendCaptainMessage(crashWindowInput)).resolves.toEqual({
          status: 'accepted',
          commandId: crashWindowInput.commandId,
        });
        expect(server.prompts).toHaveLength(3);
      } finally {
        restarted.dispose();
      }
    } finally {
      adapter.dispose();
      await server.close();
    }
  });

  it('reconciles the exact persisted session when creation commits before the response is lost', async () => {
    const fixture = await world();
    await fixture.store.initialize();
    const server = new FakeOpenCodeServer(fixture.installation.codeRoot);
    const endpoint = await server.start();
    server.destroyCreateAfterCommit = true;
    const inspector = new FakeProcessInspector();
    const launcher = new FakeLauncher(endpoint);
    const adapter = new OpenCodePrimarySessionAdapter(
      fixture.installation,
      fixture.settings,
      fixture.store,
      new FixedCredentialStore(),
      { inspector, launcher, requestTimeoutMs: 200 },
    );
    try {
      await expect(adapter.start()).resolves.toMatchObject({ state: 'recovering' });
      await expect(adapter.reconnect()).resolves.toMatchObject({ state: 'connected' });
      expect(launcher.launches).toBe(1);
      expect(server.createCount).toBe(1);
    } finally {
      adapter.dispose();
      await server.close();
    }
  });

  it('enters observed-only mode when a live external Firstmate primary is recorded', async () => {
    const fixture = await world();
    await fixture.store.initialize();
    const server = new FakeOpenCodeServer(fixture.installation.codeRoot);
    const endpoint = await server.start();
    const inspector = new FakeProcessInspector();
    inspector.externalPid = 7777;
    await writeFile(path.join(fixture.installation.home, 'state', '.lock'), '7777\n');
    const launcher = new FakeLauncher(endpoint);
    const adapter = new OpenCodePrimarySessionAdapter(
      fixture.installation,
      fixture.settings,
      fixture.store,
      new FixedCredentialStore(),
      { inspector, launcher, requestTimeoutMs: 200 },
    );
    try {
      await expect(adapter.start()).resolves.toEqual({ state: 'observed-only', reason: 'external-primary' });
      expect(launcher.launches).toBe(0);
      expect(server.createCount).toBe(0);
    } finally {
      adapter.dispose();
      await server.close();
    }
  });
});
