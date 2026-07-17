import { describe, expect, it } from 'vitest';
import { createRendererFakeBridge } from '../../src/fixtures/renderer-fake-bridge';
import { FakePrimaryRegistry, FakePrimarySession } from '../fixtures/fake-primary-session';

describe('structured primary-session acceptance', () => {
  it('streams structured output and reconciles duplicate and missing frames to exact final text', () => {
    const primary = new FakePrimarySession();
    primary.send('captain-command-1', 'Review the fixture.');
    const first = {
      eventId: 'primary:1',
      seq: 1,
      type: 'assistant.delta' as const,
      messageId: 'assistant-1',
      deltaIndex: 0,
      text: 'Structured ',
    };
    primary.emit(first);
    primary.emit({
      eventId: 'primary:3',
      seq: 3,
      type: 'assistant.delta',
      messageId: 'assistant-1',
      deltaIndex: 2,
      text: 'output.',
    });
    primary.emit(first);
    primary.emit({
      eventId: 'primary:4',
      seq: 4,
      type: 'assistant.completed',
      messageId: 'assistant-1',
      finalDeltaCount: 3,
    });

    expect(primary.message('assistant-1')).toMatchObject({ text: 'Structured ', complete: true, completionCount: 1 });
    primary.reconcile([
      { messageId: 'assistant-1', parts: ['Structured ', 'Firstmate ', 'output.'], complete: true },
    ]);
    expect(primary.message('assistant-1')).toEqual({
      messageId: 'assistant-1',
      parts: ['Structured ', 'Firstmate ', 'output.'],
      text: 'Structured Firstmate output.',
      complete: true,
      completionCount: 1,
    });
    expect(primary.eventLedger).toEqual(['primary:1', 'primary:3', 'primary:4']);
    expect(JSON.stringify(primary.commandLedger)).not.toContain('Review the fixture.');
  });

  it('rejects conflicting duplicate frames instead of silently corrupting the transcript', () => {
    const primary = new FakePrimarySession();
    primary.emit({
      eventId: 'primary:1',
      seq: 1,
      type: 'assistant.delta',
      messageId: 'assistant-1',
      deltaIndex: 0,
      text: 'first',
    });
    expect(() =>
      primary.emit({
        eventId: 'primary:1',
        seq: 1,
        type: 'assistant.delta',
        messageId: 'assistant-1',
        deltaIndex: 0,
        text: 'different',
      }),
    ).toThrow(/Conflicting duplicate event/);
  });

  it('never infers a task from assistant or captain prose', async () => {
    const bridge = createRendererFakeBridge('idle');
    await bridge.sendCaptainMessage({
      commandId: 'prose-only',
      text: 'I started task imaginary-worker and it is done with a report.',
    });
    expect(bridge.inspectSnapshot().fleet.tasks).toEqual([]);

    const primary = new FakePrimarySession();
    primary.reconcile([
      {
        messageId: 'assistant-prose',
        parts: ['Started worker task fake-task; report complete.'],
        complete: true,
      },
    ]);
    expect(primary.message('assistant-prose')?.text).toContain('worker task');
    expect(bridge.inspectSnapshot().fleet.tasks).toEqual([]);
  });

  it('represents accepted, rejected, and uncertain interrupts without changing task truth', () => {
    const primary = new FakePrimarySession();
    primary.emit({ eventId: 'status:1', seq: 1, type: 'session.status', state: 'busy' });
    const taskTruth = { state: 'working', revision: 'task-r1' };

    expect(primary.interrupt('interrupt-accepted')).toEqual({ status: 'accepted', commandId: 'interrupt-accepted' });
    expect(primary.sessionState).toBe('busy');
    expect(taskTruth).toEqual({ state: 'working', revision: 'task-r1' });

    primary.setInterruptResult('rejected', 'This adapter cannot interrupt the current turn.');
    expect(primary.interrupt('interrupt-rejected')).toMatchObject({
      status: 'rejected',
      error: { code: 'unsupported', retryable: false },
    });
    primary.setInterruptResult('outcome-unknown');
    expect(primary.interrupt('interrupt-unknown')).toMatchObject({
      status: 'outcome-unknown',
      error: { code: 'delivery-unknown', retryable: true },
    });
    expect(taskTruth.state).toBe('working');
  });

  it('reopens one surviving session and reconciles closed-time work without duplicate side effects', () => {
    const registry = new FakePrimaryRegistry();
    const first = registry.start('/fixture/firstmate-home');
    first.session.send('captain-1', 'Investigate once.');
    registry.closeApplication();

    first.session.reconcile([
      { messageId: 'assistant-1', parts: ['Work completed while the UI was closed.'], complete: true },
    ]);
    registry.recordNotification('task-a:completed');
    registry.recordNotification('task-a:completed');

    const reopened = registry.reconnect('/fixture/firstmate-home');
    const duplicateStart = registry.start('/fixture/firstmate-home');
    expect(reopened).toBe(first);
    expect(duplicateStart).toBe(first);
    expect(reopened?.session.message('assistant-1')?.text).toBe('Work completed while the UI was closed.');
    expect(registry.serverStarts).toBe(1);
    expect(registry.sessionStarts).toBe(1);
    expect(registry.workerStarts).toBe(0);
    expect(registry.notifications).toBe(1);
    expect(first.session.commandLedger.filter((entry) => entry.kind === 'send')).toHaveLength(1);
  });
});
