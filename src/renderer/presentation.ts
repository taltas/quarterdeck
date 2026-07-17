import type { AttentionItem, TaskView } from '../shared/contracts';

export function taskKindLabel(kind: TaskView['kind']): string {
  switch (kind) {
    case 'ship':
      return 'Ship work';
    case 'scout':
      return 'Scout';
    case 'secondmate':
      return 'Domain supervisor';
    case 'captain':
      return "Captain's task";
    case 'unknown':
      return 'Work item';
  }
}

export function observedTime(observedAt: string, referenceTime?: string): { label: string; absolute: string } {
  const observed = new Date(observedAt);
  const absolute = observed.toLocaleString();
  const reference = referenceTime ? Date.parse(referenceTime) : Number.NaN;
  const elapsed = reference - observed.getTime();

  if (Number.isFinite(elapsed) && elapsed >= 0) {
    if (elapsed < 60_000) return { label: 'Updated just now', absolute };
    if (elapsed < 3_600_000) {
      const minutes = Math.floor(elapsed / 60_000);
      return { label: `Updated ${minutes} ${minutes === 1 ? 'minute' : 'minutes'} ago`, absolute };
    }
    if (elapsed < 86_400_000) {
      const hours = Math.floor(elapsed / 3_600_000);
      return { label: `Updated ${hours} ${hours === 1 ? 'hour' : 'hours'} ago`, absolute };
    }
  }

  return {
    label: `Observed ${observed.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`,
    absolute,
  };
}

export function matchingCaptainConcern(item: AttentionItem, task: TaskView | undefined) {
  return task?.openConcerns.find(
    (concern) => concern.key === item.key && concern.audience === 'captain',
  );
}

export function isCaptainAction(item: AttentionItem, task: TaskView | undefined): boolean {
  if (item.kind === 'failure') return false;
  return Boolean(matchingCaptainConcern(item, task));
}

export function attentionActionLabel(item: AttentionItem): string {
  switch (item.status) {
    case 'open':
      return "Reply with Captain's input";
    case 'sending':
      return 'Sending response';
    case 'sent-awaiting-confirmation':
      return 'Response sent - waiting for confirmation';
    case 'uncertain':
      return 'Response delivery uncertain';
  }
}

export function timelineTypeLabel(type: TaskView['timeline'][number]['type']): string {
  switch (type) {
    case 'request-received':
      return 'Request received';
    case 'delegated':
      return 'Work delegated';
    case 'worker-started':
      return 'Work started';
    case 'progress-observed':
      return 'Progress observed';
    case 'decision-required':
      return 'Captain input requested';
    case 'response-sent':
      return 'Response sent';
    case 'work-resumed':
      return 'Work resumed';
    case 'external-wait':
      return 'External wait';
    case 'report-ready':
      return 'Report ready';
    case 'failed':
      return 'Failed';
    case 'completed':
      return 'Completed';
    case 'interrupted':
      return 'Interrupted';
  }
}
