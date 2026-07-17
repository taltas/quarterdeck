import { describe, expect, it } from 'vitest';
import { scenarioSnapshot } from '../../src/fixtures/scenarios';
import { statusLanguage } from '../../src/shared/status-language';

describe('deterministic scenarios', () => {
  it('keeps two concurrent workers independent', () => {
    const snapshot = scenarioSnapshot('two-workers');
    const [auth, release] = snapshot.fleet.tasks;
    expect(auth?.project).toBe('Atlas');
    expect(statusLanguage(auth!).label).toBe('Working');
    expect(release?.project).toBe('Beacon');
    expect(statusLanguage(release!).label).toBe('Waiting on an external event');
    expect(auth?.timeline.every((event) => event.eventId.startsWith('auth-review'))).toBe(true);
    expect(release?.timeline.every((event) => event.eventId.startsWith('release-notes'))).toBe(true);
  });

  it('shows waiting-for-input only for a captain concern', () => {
    const snapshot = scenarioSnapshot('needs-attention');
    expect(snapshot.attention).toHaveLength(1);
    expect(snapshot.attention[0]?.detail).toContain('support teams or end users');
    expect(statusLanguage(snapshot.fleet.tasks[0]!).label).toBe('Needs your decision');
  });

  it('keeps report availability separate from task identity', () => {
    const snapshot = scenarioSnapshot('report-completion');
    expect(snapshot.fleet.tasks[0]?.artifacts[0]?.artifactId).toBe('report-auth-review');
    expect(snapshot.fleet.tasks[0]?.queue.state).toBe('done');
  });

  it('distinguishes authoritative failure from unknown endpoint state in status language', () => {
    const failed = scenarioSnapshot('task-failure').fleet.tasks[0]!;
    expect(statusLanguage(failed)).toMatchObject({ label: 'Failed', tone: 'failure' });

    const unknown = structuredClone(failed);
    unknown.worker = {
      state: 'unknown',
      source: 'absent',
      detail: 'The endpoint could not be observed.',
      observedAt: failed.worker.observedAt,
    };
    unknown.openConcerns = [];
    expect(statusLanguage(unknown)).toEqual({
      label: 'Status unavailable',
      detail: 'The endpoint could not be observed.',
      tone: 'neutral',
    });
  });
});
