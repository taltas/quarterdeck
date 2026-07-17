import type { ArtifactRef, AttentionItem, TaskView } from '../../shared/contracts';
import { statusLanguage } from '../../shared/status-language';
import { TaskCard } from './TaskCard';

type WorkGroup = { label: string; empty: string; tasks: TaskView[] };

function groups(tasks: TaskView[], attention: AttentionItem[]): WorkGroup[] {
  const needs = new Set(attention.map((item) => item.taskUid));
  return [
    {
      label: 'Needs you',
      empty: 'Nothing needs your action right now.',
      tasks: tasks.filter((task) => needs.has(task.taskUid)),
    },
    {
      label: 'In progress',
      empty: 'Nothing is underway.',
      tasks: tasks.filter((task) => !needs.has(task.taskUid) && ['working', 'blocked', 'parked'].includes(task.worker.state)),
    },
    {
      label: 'Next',
      empty: 'Nothing is queued.',
      tasks: tasks.filter((task) => !needs.has(task.taskUid) && (task.worker.state === 'paused' || task.queue.state === 'queued')),
    },
    {
      label: 'Recent',
      empty: 'No recent completions are in the current baseline.',
      tasks: tasks.filter((task) => !needs.has(task.taskUid) && (task.queue.state === 'done' || task.worker.state === 'failed')),
    },
  ];
}

export function WorkRail({
  tasks,
  attention,
  selectedTask,
  onSelectTask,
  onBack,
  onOpenArtifact,
  onFocusTask,
  onReply,
}: {
  tasks: TaskView[];
  attention: AttentionItem[];
  selectedTask: TaskView | undefined;
  onSelectTask: (task: TaskView) => void;
  onBack: () => void;
  onOpenArtifact: (artifact: ArtifactRef) => void;
  onFocusTask: (task: TaskView) => void;
  onReply: (attention: AttentionItem) => void;
}) {
  if (selectedTask) {
    const status = statusLanguage(selectedTask);
    const selectedAttention = attention.find((item) => item.taskUid === selectedTask.taskUid);
    return (
      <aside className="work-rail" aria-labelledby="task-detail-heading">
        <button className="text-action back-action" type="button" onClick={onBack}>
          Back to work
        </button>
        <h2 id="task-detail-heading">{selectedTask.title}</h2>
        <p className="task-project">{selectedTask.project}</p>
        <div className={`outcome-block tone-${status.tone}`}>
          <strong>{status.label}</strong>
          <p>{status.detail}</p>
        </div>
        {selectedTask.endpoint?.backend === 'cmux' ? (
          <button type="button" className="secondary-button" onClick={() => onFocusTask(selectedTask)}>
            Open task in cmux
          </button>
        ) : null}
        {selectedAttention ? (
          <div className="attention-panel">
            <span className="eyebrow">Needs you</span>
            <strong>{selectedAttention.title}</strong>
            <p>{selectedAttention.detail}</p>
            <button
              type="button"
              disabled={selectedAttention.status !== 'open'}
              onClick={() => onReply(selectedAttention)}
            >
              {selectedAttention.status === 'open' ? 'Reply in conversation' : 'Response sent - awaiting confirmation'}
            </button>
          </div>
        ) : null}
        {selectedTask.artifacts.length > 0 ? (
          <section aria-labelledby="artifact-heading">
            <h3 id="artifact-heading">Artifacts</h3>
            {selectedTask.artifacts.map((artifact) => (
              <button
                type="button"
                className="artifact-action"
                key={artifact.artifactId}
                onClick={() => onOpenArtifact(artifact)}
              >
                <span>{artifact.label}</span>
                <span>{artifact.state}</span>
              </button>
            ))}
          </section>
        ) : null}
        <section aria-labelledby="activity-heading">
          <h3 id="activity-heading">Activity</h3>
          {selectedTask.timeline.length === 0 ? (
            <p className="empty-copy">No task activity has been observed since Quarterdeck connected.</p>
          ) : (
            <ol className="timeline">
              {[...selectedTask.timeline].reverse().map((event) => (
                <li key={event.eventId}>
                  <span>{event.summary}</span>
                  <time dateTime={event.observedAt} title={event.observedAt}>
                    Observed {new Date(event.observedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </time>
                </li>
              ))}
            </ol>
          )}
        </section>
        <details className="advanced-details">
          <summary>Advanced diagnostics</summary>
          <dl>
            <div><dt>Task ID</dt><dd>{selectedTask.diagnostics.taskId}</dd></div>
            <div><dt>Queue</dt><dd>{selectedTask.queue.state}</dd></div>
            <div><dt>Worker state</dt><dd>{selectedTask.worker.state}</dd></div>
            <div><dt>State source</dt><dd>{selectedTask.diagnostics.stateSource}</dd></div>
            <div><dt>Revision</dt><dd>{selectedTask.revision}</dd></div>
            <div><dt>Runtime</dt><dd>{selectedTask.diagnostics.workerRuntime ?? 'Not reported'}</dd></div>
            <div><dt>Model</dt><dd>{selectedTask.diagnostics.model ?? 'Not reported'}</dd></div>
            <div><dt>Session provider</dt><dd>{selectedTask.diagnostics.sessionProvider ?? 'Not reported'}</dd></div>
          </dl>
        </details>
      </aside>
    );
  }

  return (
    <aside className="work-rail" aria-labelledby="work-heading">
      <div className="rail-heading">
        <div>
          <span className="eyebrow">Crew and activity</span>
          <h2 id="work-heading">Work</h2>
        </div>
        <span className="quiet-count" aria-label={`${tasks.length} work items`}>{tasks.length}</span>
      </div>
      {groups(tasks, attention).map((group) => (
        <section className="work-group" key={group.label} aria-labelledby={`group-${group.label.replace(' ', '-').toLowerCase()}`}>
          <h3 id={`group-${group.label.replace(' ', '-').toLowerCase()}`}>{group.label}</h3>
          {group.tasks.length === 0 ? (
            <p className="empty-copy">{group.empty}</p>
          ) : (
            <ul className="task-list">
              {group.tasks.map((task) => <TaskCard key={task.taskUid} task={task} onSelect={onSelectTask} />)}
            </ul>
          )}
        </section>
      ))}
    </aside>
  );
}
