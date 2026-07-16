import { describe, expect, it } from 'vitest';
import { appSnapshotSchema, sendMessageInputSchema } from '../../src/shared/contracts';
import { scenarioSnapshot } from '../../src/fixtures/scenarios';

describe('shared contracts', () => {
  it('accepts a versioned application snapshot', () => {
    expect(appSnapshotSchema.parse(scenarioSnapshot('two-workers')).schema).toBe('qd.app-snapshot.v1');
  });

  it('rejects unknown bridge input fields and blank messages', () => {
    expect(() =>
      sendMessageInputSchema.parse({ commandId: 'command-1', text: 'hello', rawNodeHandle: '/tmp/private' }),
    ).toThrow();
    expect(() => sendMessageInputSchema.parse({ commandId: 'command-1', text: '   ' })).toThrow();
  });

  it('fails closed on an incompatible contract version', () => {
    expect(() => appSnapshotSchema.parse({ ...scenarioSnapshot('idle'), schema: 'qd.app-snapshot.v2' })).toThrow();
  });
});
