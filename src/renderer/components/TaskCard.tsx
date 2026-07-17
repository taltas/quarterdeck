import { type KeyboardEvent } from 'react';
import type { TaskView } from '../../shared/contracts';
import { statusLanguage } from '../../shared/status-language';
import { observedTime, taskKindLabel } from '../presentation';

export function TaskCard({
  task,
  needsAttention,
  referenceTime,
  onSelect,
  buttonRef,
}: {
  task: TaskView;
  needsAttention: boolean;
  referenceTime: string;
  onSelect: (task: TaskView) => void;
  buttonRef: (node: HTMLButtonElement | null) => void;
}) {
  const status = statusLanguage(task);
  const artifact = task.artifacts.find((candidate) => candidate.state !== 'missing');
  const observed = observedTime(task.worker.observedAt, referenceTime);
  const kind = taskKindLabel(task.kind);

  const moveFocus = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const rail = event.currentTarget.closest('.work-rail');
    const cards = Array.from(rail?.querySelectorAll<HTMLButtonElement>('.task-card') ?? []);
    if (cards.length < 2) return;
    const current = cards.indexOf(event.currentTarget);
    const direction = event.key === 'ArrowDown' ? 1 : -1;
    const next = cards[(current + direction + cards.length) % cards.length];
    if (next) {
      event.preventDefault();
      next.focus();
    }
  };

  return (
    <li>
      <button
        type="button"
        className={`task-card tone-${status.tone}`}
        ref={buttonRef}
        aria-label={`${task.title}, ${task.project}, ${kind}, ${status.label}, ${observed.label}`}
        data-needs-attention={needsAttention ? 'true' : undefined}
        onClick={() => onSelect(task)}
        onKeyDown={moveFocus}
      >
        <span className="task-title">{task.title}</span>
        <span className="task-context"><span>{task.project}</span><span aria-hidden="true">/</span><span>{kind}</span></span>
        <span className="task-status">
          <span className="status-mark" aria-hidden="true" />
          {status.label}
        </span>
        <span className="task-detail">{status.detail}</span>
        <time className="task-time" dateTime={task.worker.observedAt} title={observed.absolute}>{observed.label}</time>
        {artifact ? (
          <span className="artifact-indicator">
            {artifact.kind === 'pr' ? 'Pull request' : artifact.kind === 'report' ? 'Report' : 'Local result'} {artifact.state}
          </span>
        ) : null}
      </button>
    </li>
  );
}
