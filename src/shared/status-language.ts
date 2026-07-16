import type { TaskView } from './contracts';

export type StatusLanguage = {
  label: string;
  detail: string;
  tone: 'neutral' | 'active' | 'attention' | 'failure' | 'complete';
};

export function statusLanguage(task: TaskView): StatusLanguage {
  const captainConcern = task.openConcerns.find((concern) => concern.audience === 'captain');
  if (captainConcern) {
    return { label: 'Needs your decision', detail: captainConcern.summary, tone: 'attention' };
  }
  if (task.worker.state === 'failed') {
    return { label: 'Failed', detail: task.worker.detail ?? 'The requested work did not complete.', tone: 'failure' };
  }
  if (task.worker.state === 'done' && task.queue.state === 'done') {
    return { label: 'Completed', detail: task.worker.detail ?? 'The result is available.', tone: 'complete' };
  }
  if (task.worker.state === 'done') {
    return { label: 'Result ready', detail: task.worker.detail ?? 'Firstmate is reviewing the result.', tone: 'complete' };
  }
  if (task.worker.state === 'paused') {
    return {
      label: 'Waiting on an external event',
      detail: task.worker.detail ?? 'Work will resume when the external event occurs.',
      tone: 'neutral',
    };
  }
  if (task.queue.state === 'queued') {
    return { label: 'Queued', detail: task.queue.reason ?? 'Firstmate will begin this when ready.', tone: 'neutral' };
  }
  if (task.worker.state === 'working') {
    return { label: 'Working', detail: task.worker.detail ?? 'Progress is being observed.', tone: 'active' };
  }
  if (task.worker.state === 'blocked' || task.worker.state === 'parked') {
    return { label: 'Needs help', detail: task.worker.detail ?? 'Firstmate is deciding the next step.', tone: 'attention' };
  }
  return { label: 'Status unavailable', detail: task.worker.detail ?? 'The latest state could not be confirmed.', tone: 'neutral' };
}
