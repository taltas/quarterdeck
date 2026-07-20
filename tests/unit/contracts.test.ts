import { describe, expect, it } from 'vitest';
import { appSnapshotSchema, conversationMessageSchema, sendMessageInputSchema } from '../../src/shared/contracts';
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

  it('accepts optional image attachments and validates their required fields', () => {
    const attachment = { kind: 'image', name: 'evidence.png', mime: 'image/png', data: 'aW1hZ2U=' } as const;
    expect(sendMessageInputSchema.parse({ commandId: 'command-1', text: 'Review this', attachments: [attachment] })).toMatchObject({
      attachments: [attachment],
    });
    expect(sendMessageInputSchema.parse({ commandId: 'command-2', text: 'No image' }).attachments).toBeUndefined();
    expect(conversationMessageSchema.parse({
      messageId: 'message-1',
      role: 'captain',
      status: 'sent',
      text: 'Review this',
      attachments: [attachment],
      createdAt: '2026-07-19T12:00:00.000Z',
    }).attachments).toEqual([attachment]);
    expect(() => sendMessageInputSchema.parse({
      commandId: 'command-3',
      text: 'Invalid image',
      attachments: [{ kind: 'image', name: 'evidence.png', data: 'aW1hZ2U=' }],
    })).toThrow();
  });

  it('fails closed on an incompatible contract version', () => {
    expect(() => appSnapshotSchema.parse({ ...scenarioSnapshot('idle'), schema: 'qd.app-snapshot.v2' })).toThrow();
  });
});
