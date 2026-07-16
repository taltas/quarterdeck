import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type {
  AttentionItem,
  ConversationView,
  QuarterdeckBridge,
  SendMessageInput,
  TaskView,
} from '../../shared/contracts';
import { MarkdownContent } from './MarkdownContent';

export function Conversation({
  bridge,
  conversation,
  tasks,
  attention,
  connected,
  decisionRef,
  onDecisionHandled,
  onOpenTask,
  onReply,
}: {
  bridge: QuarterdeckBridge;
  conversation: ConversationView;
  tasks: TaskView[];
  attention: AttentionItem[];
  connected: boolean;
  decisionRef?: SendMessageInput['decisionRef'];
  onDecisionHandled: () => void;
  onOpenTask: (task: TaskView) => void;
  onReply: (attention: AttentionItem) => void;
}) {
  const [draft, setDraft] = useState('');
  const [dispatching, setDispatching] = useState(false);
  const [interrupting, setInterrupting] = useState(false);
  const [sendError, setSendError] = useState<string>();
  const composer = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (decisionRef) composer.current?.focus();
  }, [decisionRef]);

  const send = async (): Promise<void> => {
    const text = draft.trim();
    if (!text || dispatching || !connected) return;
    setDispatching(true);
    setSendError(undefined);
    const commandId = crypto.randomUUID();
    const input: SendMessageInput = decisionRef ? { commandId, text, decisionRef } : { commandId, text };
    const receipt = await bridge.sendCaptainMessage(input);
    if (receipt.status === 'accepted') {
      setDraft('');
      onDecisionHandled();
    } else setSendError(receipt.error.message);
    setDispatching(false);
  };

  const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.nativeEvent.isComposing) return;
    const wantsSend = event.key === 'Enter' && (!event.shiftKey || event.metaKey || event.ctrlKey);
    if (wantsSend) {
      event.preventDefault();
      void send();
    }
  };

  const interrupt = async (): Promise<void> => {
    if (interrupting) return;
    setInterrupting(true);
    const receipt = await bridge.interruptPrimary({ commandId: crypto.randomUUID() });
    if (receipt.status !== 'accepted') setSendError(receipt.error.message);
    setInterrupting(false);
  };

  return (
    <section className="conversation-region" aria-labelledby="conversation-heading">
      <header className="conversation-header">
        <div>
          <span className="eyebrow">Firstmate conversation</span>
          <h1 id="conversation-heading">Command surface</h1>
        </div>
        <div className="session-state" role="status">
          <span className={`status-mark ${conversation.sessionState === 'busy' ? 'active' : ''}`} aria-hidden="true" />
          {conversation.sessionState === 'busy' ? 'Firstmate is working' : 'Ready'}
        </div>
      </header>

      <div className="transcript" aria-live="polite">
        {conversation.messages.map((message) => (
          <article className={`message message-${message.role}`} key={message.messageId}>
            <div className="message-meta">
              <strong>{message.role === 'captain' ? 'You' : message.role === 'firstmate' ? 'Firstmate' : 'Quarterdeck'}</strong>
              <span>{message.status === 'streaming' ? 'Working' : message.status}</span>
            </div>
            {message.text ? (
              <div className="message-body">
                <MarkdownContent
                  markdown={message.text}
                  onOpenHttps={(url) => void bridge.openExternalHttps({ url, commandId: crypto.randomUUID() })}
                />
              </div>
            ) : (
              <p className="working-line">Reviewing your request...</p>
            )}
          </article>
        ))}

        {tasks.length > 0 ? (
          <section className="delegation-summary" aria-labelledby="delegation-heading">
            <span className="eyebrow">Coordinated work</span>
            <h2 id="delegation-heading">Started {tasks.length} {tasks.length === 1 ? 'piece' : 'pieces'} of work</h2>
            {tasks.map((task) => (
              <button key={task.taskUid} type="button" onClick={() => onOpenTask(task)}>
                {task.title}
              </button>
            ))}
          </section>
        ) : null}

        {attention.map((item) => (
          <section className="attention-inline" key={item.attentionId} aria-labelledby={`${item.attentionId}-heading`}>
            <span className="eyebrow">Needs you</span>
            <h2 id={`${item.attentionId}-heading`}>{item.title}</h2>
            <p>{item.detail}</p>
            <button type="button" disabled={item.status !== 'open'} onClick={() => onReply(item)}>
              {item.status === 'open' ? 'Reply below' : 'Response sent - awaiting confirmation'}
            </button>
          </section>
        ))}
      </div>

      <form className="composer" aria-label="Message Firstmate" onSubmit={(event) => { event.preventDefault(); void send(); }}>
        {decisionRef ? (
          <div className="reply-context">
            Replying to a requested decision
            <button type="button" className="text-action" onClick={onDecisionHandled}>Cancel</button>
          </div>
        ) : null}
        <label htmlFor="captain-message">Message Firstmate</label>
        <textarea
          id="captain-message"
          ref={composer}
          rows={3}
          value={draft}
          disabled={!connected}
          placeholder={connected ? 'Describe the outcome you want...' : 'Reconnect to send a message'}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={keyDown}
        />
        <div className="composer-actions">
          <span className="composer-hint">Enter to send, Shift+Enter for a new line</span>
          {conversation.sessionState === 'busy' ? (
            <button className="secondary-button" type="button" onClick={() => void interrupt()} disabled={interrupting}>
              {interrupting ? 'Interrupt requested' : 'Interrupt'}
            </button>
          ) : null}
          <button type="submit" disabled={!connected || dispatching || !draft.trim()}>
            {dispatching ? 'Sending...' : 'Send'}
          </button>
        </div>
        {sendError ? <p className="field-error" role="alert">{sendError}</p> : null}
      </form>
    </section>
  );
}
