import type { TaskView } from '../../shared/contracts';
import { statusLanguage } from '../../shared/status-language';

export function TaskCard({ task, onSelect }: { task: TaskView; onSelect: (task: TaskView) => void }) {
  const status = statusLanguage(task);
  const report = task.artifacts.find((artifact) => artifact.kind === 'report');
  return (
    <li>
      <button
        type="button"
        className={`task-card tone-${status.tone}`}
        aria-label={`${task.title}, ${status.label}`}
        onClick={() => onSelect(task)}
      >
        <span className="task-title">{task.title}</span>
        <span className="task-project">{task.project}</span>
        <span className="task-status">
          <span className="status-mark" aria-hidden="true" />
          {status.label}
        </span>
        <span className="task-detail">{status.detail}</span>
        {report ? <span className="artifact-indicator">Report available</span> : null}
      </button>
    </li>
  );
}
