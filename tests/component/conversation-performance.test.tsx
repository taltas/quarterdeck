// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRendererFakeBridge } from '../../src/fixtures/renderer-fake-bridge';
import {
  Conversation,
  type ConversationScrollState,
} from '../../src/renderer/components/Conversation';
import type { ConversationMessage } from '../../src/shared/contracts';

const markdown = vi.hoisted(() => ({ render: vi.fn() }));

vi.mock('../../src/renderer/components/MarkdownContent', () => ({
  MarkdownContent: ({ markdown: source }: { markdown: string }) => {
    markdown.render(source);
    return <p>{source}</p>;
  },
}));

afterEach(() => {
  cleanup();
  markdown.render.mockReset();
});

function ConversationHarness({ messages }: { messages: ConversationMessage[] }) {
  const [draft, setDraft] = useState('');
  const scrollState = useRef<ConversationScrollState>(undefined);
  return (
    <Conversation
      bridge={createRendererFakeBridge('idle')}
      conversation={{ conversationId: 'long-history', sessionState: 'idle', messages }}
      tasks={[]}
      attention={[]}
      connected
      draft={draft}
      dispatching={false}
      onDraftChange={setDraft}
      onDispatchingChange={() => undefined}
      onFeedbackChange={() => undefined}
      onInterruptChange={() => undefined}
      onDecisionHandled={() => undefined}
      onOpenTask={() => undefined}
      onReply={() => undefined}
      onOpenArtifact={() => undefined}
      onOpenHttps={() => undefined}
      scrollState={scrollState}
    />
  );
}

describe('conversation rendering performance', () => {
  it('does not re-render unchanged Markdown when the draft changes in a long conversation', async () => {
    const messages = Array.from({ length: 100 }, (_, index): ConversationMessage => ({
      messageId: `message-${index}`,
      role: index % 2 === 0 ? 'captain' : 'firstmate',
      status: 'complete',
      text: `Message **${index}**`,
      createdAt: '2026-07-18T12:00:00.000Z',
    }));
    const user = userEvent.setup();
    render(<ConversationHarness messages={messages} />);

    expect(markdown.render).toHaveBeenCalledTimes(100);
    await user.type(screen.getByRole('textbox', { name: 'Message Firstmate' }), 'draft');
    expect(markdown.render).toHaveBeenCalledTimes(100);
  });

  it('follows new messages only while the reader is near the bottom', () => {
    const message = (index: number): ConversationMessage => ({
      messageId: `message-${index}`,
      role: 'firstmate',
      status: 'complete',
      text: `Message ${index}`,
      createdAt: '2026-07-18T12:00:00.000Z',
    });
    let scrollHeight = 1000;
    const { rerender } = render(<ConversationHarness messages={[message(0)]} />);
    const transcript = screen.getByLabelText('Conversation transcript');
    Object.defineProperties(transcript, {
      scrollHeight: { configurable: true, get: () => scrollHeight },
      clientHeight: { configurable: true, value: 200 },
    });

    transcript.scrollTop = 300;
    fireEvent.scroll(transcript);
    scrollHeight = 1100;
    rerender(<ConversationHarness messages={[message(0), message(1)]} />);
    expect(transcript.scrollTop).toBe(300);

    transcript.scrollTop = 860;
    fireEvent.scroll(transcript);
    scrollHeight = 1200;
    rerender(<ConversationHarness messages={[message(0), message(1), message(2)]} />);
    expect(transcript.scrollTop).toBe(1200);
  });
});
