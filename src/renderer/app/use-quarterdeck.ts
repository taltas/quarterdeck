import { useEffect, useState } from 'react';
import type { AppEvent, AppSnapshot, QuarterdeckBridge, SafeError } from '../../shared/contracts';

function applyEvent(snapshot: AppSnapshot, event: AppEvent): AppSnapshot {
  const next = structuredClone(snapshot);
  next.throughSeq = Math.max(next.throughSeq, event.seq);
  next.diagnostics.lastEventSeq = next.throughSeq;
  next.generatedAt = event.observedAt;

  switch (event.type) {
    case 'connection.changed':
      next.connection = event.payload;
      break;
    case 'conversation.reconciled':
      next.conversation = event.payload;
      break;
    case 'message.changed': {
      const index = next.conversation.messages.findIndex((message) => message.messageId === event.payload.messageId);
      if (index >= 0) next.conversation.messages[index] = event.payload;
      else next.conversation.messages.push(event.payload);
      break;
    }
    case 'fleet.reconciled':
      next.fleet = event.payload;
      break;
    case 'task.changed': {
      const index = next.fleet.tasks.findIndex((task) => task.taskUid === event.payload.taskUid);
      if (index >= 0) next.fleet.tasks[index] = event.payload;
      else next.fleet.tasks.push(event.payload);
      break;
    }
    case 'attention.reconciled':
      next.attention = event.payload;
      break;
    case 'attention.changed': {
      if (event.payload) {
        const index = next.attention.findIndex((item) => item.attentionId === event.payload?.attentionId);
        if (index >= 0) next.attention[index] = event.payload;
        else next.attention.push(event.payload);
      }
      break;
    }
    case 'settings.changed':
      next.settings = event.payload;
      break;
    case 'command.result':
      break;
  }
  return next;
}

export function useQuarterdeck(bridge: QuarterdeckBridge): {
  snapshot: AppSnapshot | undefined;
  error: SafeError | undefined;
  resync: () => Promise<void>;
} {
  const [snapshot, setSnapshot] = useState<AppSnapshot>();
  const [error, setError] = useState<SafeError>();

  const resync = async (): Promise<void> => {
    const result = await bridge.getSnapshot();
    if (result.ok) {
      setSnapshot(result.value);
      setError(undefined);
    } else setError(result.error);
  };

  useEffect(() => {
    let active = true;
    let subscriptionId: string | undefined;

    const connect = async (): Promise<void> => {
      const baseline = await bridge.getSnapshot();
      if (!active) return;
      if (!baseline.ok) {
        setError(baseline.error);
        return;
      }
      setSnapshot(baseline.value);
      const subscription = await bridge.subscribe({ afterSeq: baseline.value.throughSeq }, (event) => {
        if (active) setSnapshot((current) => (current ? applyEvent(current, event) : current));
      });
      if (!active) {
        if (subscription.ok && subscription.value.replay === 'complete') {
          bridge.unsubscribe({ subscriptionId: subscription.value.subscriptionId });
        }
        return;
      }
      if (!subscription.ok) {
        setError(subscription.error);
      } else if (subscription.value.replay === 'resync-required') {
        await connect();
      } else subscriptionId = subscription.value.subscriptionId;
    };

    void connect();
    return () => {
      active = false;
      if (subscriptionId) bridge.unsubscribe({ subscriptionId });
    };
  }, [bridge]);

  return { snapshot, error, resync };
}
