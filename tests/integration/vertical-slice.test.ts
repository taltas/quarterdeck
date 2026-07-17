import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppEvent } from '../../src/shared/contracts';
import { ManualClock } from '../../src/main/fake/clock';
import { FakeQuarterdeckService } from '../../src/main/fake/fake-quarterdeck-service';
import { AtomicJsonStore } from '../../src/main/persistence/atomic-store';

const roots: string[] = [];

async function harness(scenario: ConstructorParameters<typeof FakeQuarterdeckService>[2] = 'idle') {
  const root = await mkdtemp(path.join(os.tmpdir(), 'quarterdeck-test-'));
  roots.push(root);
  const clock = new ManualClock();
  const service = new FakeQuarterdeckService(new AtomicJsonStore(root), clock, scenario);
  await service.initialize();
  return { root, clock, service };
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('fake-backed vertical slice', () => {
  it('preserves a disconnected demo entrypoint until an explicit reconnect', async () => {
    const { service } = await harness('disconnected');
    const before = service.getSnapshot();
    expect(before.ok && before.value.connection.state).toBe('disconnected');
    await expect(service.sendCaptainMessage({ commandId: 'while-disconnected', text: 'Do not accept this.' })).resolves.toMatchObject({
      status: 'rejected',
      error: { code: 'disconnected' },
    });
    await expect(service.interruptPrimary({ commandId: 'interrupt-while-disconnected' })).resolves.toMatchObject({
      status: 'rejected',
      error: { code: 'disconnected' },
    });

    await expect(service.retryConnection()).resolves.toEqual({ ok: true, value: undefined });
    const after = service.getSnapshot();
    expect(after.ok && after.value.connection.state).toBe('ready');
  });

  it('runs captain request through streaming, delegation, report, and summary in deterministic order', async () => {
    const { service, clock } = await harness();
    const events: AppEvent[] = [];
    const subscription = service.subscribe(0, (event) => events.push(event));
    expect(subscription.ok && subscription.value.replay).toBe('complete');

    const receipt = await service.sendCaptainMessage({
      commandId: 'request-1',
      text: 'Investigate how login failures are reported and return a recommendation.',
    });
    expect(receipt.status).toBe('accepted');

    clock.advanceBy(120);
    expect(
      events.some(
        (event) => event.type === 'message.changed' && event.payload.status === 'streaming' && event.payload.text.length > 0,
      ),
    ).toBe(true);

    clock.runAll();
    await service.flushPersistence();
    const snapshotResult = service.getSnapshot();
    expect(snapshotResult.ok).toBe(true);
    if (!snapshotResult.ok) return;

    const snapshot = snapshotResult.value;
    expect(snapshot.conversation.messages.filter((message) => message.role === 'captain')).toHaveLength(1);
    expect(snapshot.fleet.tasks).toHaveLength(1);
    expect(snapshot.fleet.tasks[0]?.timeline.some((event) => event.type === 'delegated')).toBe(true);
    expect(snapshot.fleet.tasks[0]?.artifacts[0]?.artifactId).toBe('report-auth-review');
    expect(snapshot.conversation.messages.at(-1)?.text).toContain('Recommendation');
    expect(snapshot.conversation.sessionState).toBe('idle');

    const delegatedIndex = events.findIndex((event) => event.type === 'task.changed');
    const reportIndex = events.findIndex(
      (event) => event.type === 'task.changed' && event.payload.artifacts.some((artifact) => artifact.kind === 'report'),
    );
    const summaryIndex = events.findIndex(
      (event) => event.type === 'message.changed' && event.payload.messageId.endsWith('-summary'),
    );
    expect(delegatedIndex).toBeGreaterThan(-1);
    expect(reportIndex).toBeGreaterThan(delegatedIndex);
    expect(summaryIndex).toBeGreaterThan(reportIndex);
  });

  it('suppresses duplicate commands and duplicate workers', async () => {
    const { service, clock } = await harness();
    const input = { commandId: 'same-command', text: 'Review login failures.' };
    await service.sendCaptainMessage(input);
    await service.sendCaptainMessage(input);
    clock.runAll();
    await service.flushPersistence();
    const result = service.getSnapshot();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.conversation.messages.filter((message) => message.role === 'captain')).toHaveLength(1);
    expect(result.value.fleet.tasks).toHaveLength(1);
    expect(result.value.conversation.messages.filter((message) => message.messageId.endsWith('-summary'))).toHaveLength(1);
  });

  it('interrupts the primary turn without marking delegated work failed', async () => {
    const { service, clock } = await harness();
    await service.sendCaptainMessage({ commandId: 'request-interrupt', text: 'Review login failures.' });
    clock.advanceBy(120);
    const receipt = await service.interruptPrimary({ commandId: 'interrupt-1' });
    expect(receipt.status).toBe('accepted');
    clock.runAll();
    await service.flushPersistence();
    const result = service.getSnapshot();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.conversation.sessionState).toBe('idle');
    expect(result.value.conversation.messages.some((message) => message.status === 'aborted')).toBe(true);
    expect(result.value.fleet.tasks.some((task) => task.worker.state === 'failed')).toBe(false);
    expect(result.value.conversation.messages.some((message) => message.messageId.endsWith('-summary'))).toBe(false);
  });

  it('returns the report through an opaque artifact reference', async () => {
    const { service } = await harness('report-completion');
    const result = service.readArtifact('report-auth-review');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.markdown).toContain('Login failure reporting recommendation');
      expect(result.value.artifactId).toBe('report-auth-review');
    }
    expect(service.readArtifact('../outside').ok).toBe(false);
  });

  it('reconciles a partial workflow after restart without resending or duplicating state', async () => {
    const { root, service: firstService, clock: firstClock } = await harness();
    const input = { commandId: 'restart-command', text: 'Review login failures.' };
    await firstService.sendCaptainMessage(input);
    firstClock.advanceBy(270);
    await firstService.flushPersistence();
    firstService.dispose();

    const secondClock = new ManualClock();
    const secondService = new FakeQuarterdeckService(new AtomicJsonStore(root), secondClock, 'idle');
    await secondService.initialize();
    expect((await secondService.sendCaptainMessage(input)).status).toBe('accepted');
    secondClock.runAll();
    await secondService.flushPersistence();

    const result = secondService.getSnapshot();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.conversation.messages.filter((message) => message.role === 'captain')).toHaveLength(1);
    expect(result.value.fleet.tasks).toHaveLength(1);
    expect(result.value.conversation.messages.filter((message) => message.messageId.endsWith('-summary'))).toHaveLength(1);
    expect(result.value.fleet.tasks[0]?.artifacts).toHaveLength(1);
    secondService.dispose();
  });

  it('reopens completed conversation and task state without duplicate messages, workers, or artifacts', async () => {
    const { root, service: firstService } = await harness('report-completion');
    const beforeResult = firstService.getSnapshot();
    expect(beforeResult.ok).toBe(true);
    if (!beforeResult.ok) return;
    await firstService.flushPersistence();
    firstService.dispose();

    const reopened = new FakeQuarterdeckService(new AtomicJsonStore(root), new ManualClock(), 'idle');
    await reopened.initialize();
    const afterResult = reopened.getSnapshot();
    expect(afterResult.ok).toBe(true);
    if (!afterResult.ok) return;

    expect(afterResult.value.conversation.messages.map((message) => message.messageId)).toEqual(
      beforeResult.value.conversation.messages.map((message) => message.messageId),
    );
    expect(afterResult.value.fleet.tasks.map((task) => task.taskUid)).toEqual(
      beforeResult.value.fleet.tasks.map((task) => task.taskUid),
    );
    expect(afterResult.value.fleet.tasks.flatMap((task) => task.artifacts).map((artifact) => artifact.artifactId)).toEqual([
      'report-auth-review',
    ]);
    expect(afterResult.value.throughSeq).toBe(beforeResult.value.throughSeq);
    reopened.dispose();
  });

  it('writes all persisted planes atomically with owner-only permissions', async () => {
    const { root, service } = await harness();
    await service.flushPersistence();
    const files = ['conversation.v1.json', 'fleet.v1.json', 'settings.v1.json', 'event-cursor.v1.json'];
    expect((await stat(root)).mode & 0o777).toBe(0o700);
    for (const file of files) {
      expect((await stat(path.join(root, file))).mode & 0o777).toBe(0o600);
      const contents = await readFile(path.join(root, file), 'utf8');
      expect(() => JSON.parse(contents)).not.toThrow();
    }
  });
});
