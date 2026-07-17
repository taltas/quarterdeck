import { useEffect, useRef, useState } from 'react';
import type { AppEvent, AppSnapshot, QuarterdeckBridge, SafeError } from '../../shared/contracts';

function applyEvent(snapshot: AppSnapshot, event: AppEvent): AppSnapshot {
  if (event.seq <= snapshot.throughSeq) return snapshot;
  const next = structuredClone(snapshot);
  next.throughSeq = event.seq;
  next.diagnostics.lastEventSeq = event.seq;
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
      if (!event.payload) break;
      const attention = event.payload;
      const index = next.attention.findIndex((item) => item.attentionId === attention.attentionId);
      if (index >= 0) next.attention[index] = attention;
      else next.attention.push(attention);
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
  const [attempt, setAttempt] = useState(0);
  const pendingResyncs = useRef<Array<() => void>>([]);

  const resync = async (): Promise<void> => {
    await new Promise<void>((resolve) => {
      pendingResyncs.current.push(resolve);
      setAttempt((current) => current + 1);
    });
  };

  useEffect(() => {
    let active = true;
    let subscriptionId: string | undefined;
    let restartRequested = false;

    const finishAttempt = (): void => {
      if (!active) return;
      const resolvers = pendingResyncs.current.splice(0);
      for (const resolve of resolvers) resolve();
    };

    const requestAtomicRestart = (): void => {
      if (!active || restartRequested) return;
      restartRequested = true;
      setAttempt((current) => current + 1);
    };

    const connect = async (): Promise<void> => {
      while (active) {
        let baseline;
        try {
          baseline = await bridge.getSnapshot();
        } catch {
          if (active) setError({ code: 'internal', message: 'Quarterdeck could not connect to the application bridge.', retryable: true });
          finishAttempt();
          return;
        }
        if (!active) return;
        if (!baseline.ok) {
          setError(baseline.error);
          finishAttempt();
          return;
        }
        setSnapshot(baseline.value);
        setError(undefined);

        let subscription;
        try {
          subscription = await bridge.subscribe({ afterSeq: baseline.value.throughSeq }, (event) => {
            if (!active) return;
            if (event.type === 'attention.changed' && !event.payload) {
              requestAtomicRestart();
              return;
            }
            setSnapshot((current) => {
              if (!current) return current;
              if (event.seq > current.throughSeq + 1) {
                requestAtomicRestart();
                return current;
              }
              return applyEvent(current, event);
            });
          });
        } catch {
          if (active) setError({ code: 'internal', message: 'Quarterdeck could not subscribe to live updates.', retryable: true });
          finishAttempt();
          return;
        }
        if (!active) {
          if (subscription.ok && subscription.value.replay === 'complete') {
            bridge.unsubscribe({ subscriptionId: subscription.value.subscriptionId });
          }
          return;
        }
        if (!subscription.ok) {
          setError(subscription.error);
          finishAttempt();
          return;
        }
        if (subscription.value.replay === 'resync-required') continue;
        subscriptionId = subscription.value.subscriptionId;
        finishAttempt();
        return;
      }
    };

    void connect();
    return () => {
      active = false;
      if (subscriptionId) bridge.unsubscribe({ subscriptionId });
    };
  }, [attempt, bridge]);

  return { snapshot, error, resync };
}
