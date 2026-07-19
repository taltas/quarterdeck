import { memo, useCallback, useEffect, useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import type {
  AttentionItem,
  ConversationMessage,
  ConversationView,
  QuarterdeckBridge,
  SendMessageInput,
  TaskView,
} from '../../shared/contracts';
import { attentionActionLabel, isCaptainAction } from '../presentation';
import { MarkdownContent } from './MarkdownContent';

type DecisionOutcome = 'accepted' | 'uncertain' | 'cancelled';
export type ComposerFeedback = { tone: 'status' | 'error' | 'uncertain'; text: string };
export type InterruptState = 'requesting' | 'requested' | 'uncertain';
export type ConversationScrollState = { scrollTop: number; pinnedToBottom: boolean };

const BOTTOM_THRESHOLD = 48;

function messageStatus(message: ConversationMessage): string {
  switch (message.status) {
    case 'sending':
      return 'Sending';
    case 'sent':
      return 'Sent';
    case 'streaming':
      return 'Receiving';
    case 'complete':
      return message.role === 'captain' ? 'Sent' : 'Received';
    case 'aborted':
      return 'Interrupted';
    case 'uncertain':
      return 'Delivery uncertain';
  }
}

function sessionPresentation(state: ConversationView['sessionState']): { label: string; busy: boolean } {
  if (state === 'busy') return { label: 'Firstmate is working', busy: true };
  if (state === 'retrying') return { label: 'Reconnecting to Firstmate', busy: true };
  if (state === 'error') return { label: 'Firstmate needs attention', busy: false };
  return { label: 'Firstmate is ready', busy: false };
}

const MessageArticle = memo(function MessageArticle({
  message,
  onOpenHttps,
  onOpenArtifact,
}: {
  message: ConversationMessage;
  onOpenHttps: (url: string) => void;
  onOpenArtifact: (artifactId: string) => void;
}) {
  const author = message.role === 'captain' ? 'You' : message.role === 'firstmate' ? 'Firstmate' : 'Quarterdeck';
  const status = messageStatus(message);
  return (
    <article className={`message message-${message.role}`} aria-label={`${author} message, ${status}`}>
      <div className="message-meta">
        <strong>{author}</strong>
        <span>{status}</span>
        <time dateTime={message.createdAt} title={new Date(message.createdAt).toLocaleString()}>
          {new Date(message.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
        </time>
      </div>
      {message.text ? (
        <div className="message-body">
          <MarkdownContent markdown={message.text} onOpenHttps={onOpenHttps} onOpenArtifact={onOpenArtifact} />
        </div>
      ) : <p className="working-line">Firstmate is reviewing your request.</p>}
      {message.status === 'streaming' ? <span className="streaming-note">Response in progress</span> : null}
    </article>
  );
}, (previous, next) =>
  previous.message.messageId === next.message.messageId &&
  previous.message.role === next.message.role &&
  previous.message.status === next.message.status &&
  previous.message.text === next.message.text &&
  previous.message.createdAt === next.message.createdAt &&
  previous.onOpenHttps === next.onOpenHttps &&
  previous.onOpenArtifact === next.onOpenArtifact);

export function Conversation({
  bridge,
  conversation,
  tasks,
  attention,
  connected,
  draft,
  dispatching,
  sendFeedback,
  interruptState,
  decisionRef,
  decisionItem,
  onDraftChange,
  onDispatchingChange,
  onFeedbackChange,
  onInterruptChange,
  onDecisionHandled,
  onOpenTask,
  onReply,
  onOpenArtifact,
  onOpenHttps,
  scrollState,
}: {
  bridge: QuarterdeckBridge;
  conversation: ConversationView;
  tasks: TaskView[];
  attention: AttentionItem[];
  connected: boolean;
  draft: string;
  dispatching: boolean;
  sendFeedback?: ComposerFeedback | undefined;
  interruptState?: InterruptState | undefined;
  decisionRef?: SendMessageInput['decisionRef'] | undefined;
  decisionItem?: AttentionItem | undefined;
  onDraftChange: (draft: string) => void;
  onDispatchingChange: (dispatching: boolean) => void;
  onFeedbackChange: (feedback: ComposerFeedback | undefined) => void;
  onInterruptChange: (state: InterruptState | undefined) => void;
  onDecisionHandled: (outcome: DecisionOutcome) => void;
  onOpenTask: (task: TaskView) => void;
  onReply: (attention: AttentionItem) => void;
  onOpenArtifact: (artifactId: string) => void;
  onOpenHttps: (url: string) => void;
  scrollState: { current: ConversationScrollState | undefined };
}) {
  const composer = useRef<HTMLTextAreaElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const pinnedToBottom = useRef(true);
  const openHttpsRef = useRef(onOpenHttps);
  const openArtifactRef = useRef(onOpenArtifact);
  const openHttps = useCallback((url: string) => openHttpsRef.current(url), []);
  const openArtifact = useCallback((artifactId: string) => openArtifactRef.current(artifactId), []);
  const session = sessionPresentation(conversation.sessionState);
  const composerUnavailable = !connected || conversation.sessionState === 'retrying' || conversation.sessionState === 'error';
  const latestCompleteReply = [...conversation.messages].reverse().find(
    (message) => message.role === 'firstmate' && message.status === 'complete',
  );

  useEffect(() => {
    if (decisionRef) composer.current?.focus();
  }, [decisionRef]);

  useEffect(() => {
    if (conversation.sessionState !== 'busy' && interruptState) onInterruptChange(undefined);
  }, [conversation.sessionState, interruptState, onInterruptChange]);

  useLayoutEffect(() => {
    openHttpsRef.current = onOpenHttps;
    openArtifactRef.current = onOpenArtifact;
  }, [onOpenArtifact, onOpenHttps]);

  useLayoutEffect(() => {
    const node = transcript.current;
    if (!node) return;
    const saved = scrollState.current;
    pinnedToBottom.current = saved?.pinnedToBottom ?? true;
    node.scrollTop = saved?.pinnedToBottom === false ? saved.scrollTop : node.scrollHeight;
    return () => {
      scrollState.current = { scrollTop: node.scrollTop, pinnedToBottom: pinnedToBottom.current };
    };
  }, [scrollState]);

  useLayoutEffect(() => {
    const node = transcript.current;
    if (node && pinnedToBottom.current) node.scrollTop = node.scrollHeight;
  }, [conversation.messages]);

  const send = async (): Promise<void> => {
    const text = draft.trim();
    if (!text || dispatching || composerUnavailable) return;
    onDispatchingChange(true);
    onFeedbackChange({ tone: 'status', text: 'Sending to Firstmate...' });
    const commandId = crypto.randomUUID();
    const input: SendMessageInput = decisionRef ? { commandId, text, decisionRef } : { commandId, text };
    try {
      const receipt = await bridge.sendCaptainMessage(input);
      if (receipt.status === 'accepted') {
        onDraftChange('');
        onFeedbackChange({ tone: 'status', text: 'Message sent to Firstmate.' });
        if (decisionRef) onDecisionHandled('accepted');
      } else if (receipt.status === 'outcome-unknown') {
        onDraftChange('');
        onFeedbackChange({
          tone: 'uncertain',
          text: `Delivery uncertain. Firstmate may have received this message. Quarterdeck will not send it again automatically. ${receipt.error.message}`,
        });
        if (decisionRef) onDecisionHandled('uncertain');
      } else {
        onFeedbackChange({ tone: 'error', text: receipt.error.message });
      }
    } catch {
      onFeedbackChange({ tone: 'error', text: 'Quarterdeck could not send this message. Your draft is still here.' });
    } finally {
      onDispatchingChange(false);
    }
  };

  const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    const wantsSend = event.key === 'Enter' && (!event.shiftKey || event.metaKey || event.ctrlKey);
    if (wantsSend) {
      event.preventDefault();
      void send();
    }
  };

  const interrupt = async (): Promise<void> => {
    if (interruptState) return;
    onInterruptChange('requesting');
    onFeedbackChange(undefined);
    try {
      const receipt = await bridge.interruptPrimary({ commandId: crypto.randomUUID() });
      if (receipt.status === 'accepted') onInterruptChange('requested');
      else if (receipt.status === 'outcome-unknown') {
        onInterruptChange('uncertain');
        onFeedbackChange({ tone: 'uncertain', text: `Interrupt delivery uncertain. ${receipt.error.message}` });
      } else {
        onInterruptChange(undefined);
        onFeedbackChange({ tone: 'error', text: receipt.error.message });
      }
    } catch {
      onInterruptChange(undefined);
      onFeedbackChange({ tone: 'error', text: 'Quarterdeck could not request an interrupt.' });
    }
  };

  return (
    <section className="conversation-region" aria-labelledby="conversation-heading">
      <header className="conversation-header">
        <div>
          <span className="eyebrow">Persistent conversation</span>
          <h1 id="conversation-heading">Firstmate</h1>
        </div>
        <div className="session-state" role="status">
          {session.busy ? <span className="busy-indicator" aria-hidden="true" /> : <span className="status-mark" aria-hidden="true" />}
          {session.label}
        </div>
      </header>

      <div className="sr-only" aria-live="polite">
        {latestCompleteReply ? `Firstmate reply received at ${new Date(latestCompleteReply.createdAt).toLocaleTimeString()}` : ''}
      </div>
      <div className="sr-only" aria-live="assertive">
        {attention.filter((item) => item.status === 'open' && item.kind !== 'failure').map((item) => item.title).join('. ')}
      </div>

      <div
        className="transcript"
        ref={transcript}
        aria-label="Conversation transcript"
        onScroll={(event) => {
          const node = event.currentTarget;
          pinnedToBottom.current = node.scrollHeight - node.scrollTop - node.clientHeight <= BOTTOM_THRESHOLD;
          scrollState.current = { scrollTop: node.scrollTop, pinnedToBottom: pinnedToBottom.current };
        }}
      >
        {conversation.messages.map((message) => (
          <MessageArticle
            key={message.messageId}
            message={message}
            onOpenHttps={openHttps}
            onOpenArtifact={openArtifact}
          />
        ))}

        {tasks.length > 0 ? (
          <section className="delegation-summary" aria-labelledby="delegation-heading">
            <span className="eyebrow">Crew Activity</span>
            <h2 id="delegation-heading">Firstmate is coordinating {tasks.length} {tasks.length === 1 ? 'piece' : 'pieces'} of work</h2>
            {tasks.map((task) => (
              <button key={task.taskUid} type="button" onClick={() => onOpenTask(task)}>{task.title}</button>
            ))}
          </section>
        ) : null}

        {attention.map((item) => {
          const task = tasks.find((candidate) => candidate.taskUid === item.taskUid);
          const actionable = isCaptainAction(item, task);
          return (
            <section className="attention-inline" key={item.attentionId} aria-labelledby={`${item.attentionId}-heading`}>
              <span className="eyebrow">{actionable ? "Captain's input" : 'Needs attention'}</span>
              <h2 id={`${item.attentionId}-heading`}>{item.title}</h2>
              <p>{item.detail}</p>
              {actionable ? (
                <button type="button" disabled={item.status !== 'open'} onClick={() => onReply(item)}>
                  {attentionActionLabel(item)}
                </button>
              ) : task ? <button type="button" className="secondary-button" onClick={() => onOpenTask(task)}>Review task</button> : null}
            </section>
          );
        })}
      </div>

      <form className="composer" aria-label="Composer" aria-busy={dispatching} onSubmit={(event) => { event.preventDefault(); void send(); }}>
        {decisionRef ? (
          <div className="reply-context">
            <span><strong>Captain's input</strong>{decisionItem ? ` for ${decisionItem.title}` : ' for this task'}</span>
            <button type="button" className="text-action" onClick={() => onDecisionHandled('cancelled')}>Cancel reply</button>
          </div>
        ) : null}
        <label htmlFor="captain-message">Message Firstmate</label>
        <textarea
          id="captain-message"
          ref={composer}
          rows={3}
          value={draft}
          disabled={composerUnavailable || dispatching}
          aria-describedby="composer-hint composer-state"
          placeholder={connected ? 'Describe the outcome you want...' : 'Reconnect to send a message'}
          onChange={(event) => onDraftChange(event.target.value)}
          onKeyDown={keyDown}
        />
        <div className="composer-actions">
          <span className="composer-hint" id="composer-hint">Enter to send / Shift+Enter for a new line</span>
          {conversation.sessionState === 'busy' ? (
            <button className="interrupt-button" type="button" onClick={() => void interrupt()} disabled={Boolean(interruptState)}>
              {interruptState === 'requesting' ? 'Requesting interrupt...' : interruptState === 'requested' ? 'Interrupt requested' : interruptState === 'uncertain' ? 'Interrupt uncertain' : 'Interrupt Firstmate'}
            </button>
          ) : null}
          <button type="submit" disabled={composerUnavailable || dispatching || !draft.trim()}>
            {dispatching ? 'Sending...' : 'Send'}
          </button>
        </div>
        <div id="composer-state" className={`composer-feedback feedback-${sendFeedback?.tone ?? 'none'}`} role={sendFeedback?.tone === 'error' ? 'alert' : 'status'}>
          {sendFeedback?.text ?? (composerUnavailable ? 'Sending is unavailable until Firstmate reconnects.' : '')}
        </div>
      </form>
    </section>
  );
}
