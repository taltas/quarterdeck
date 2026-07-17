import type { ArtifactRef, AttentionItem, TaskView } from '../../shared/contracts';
import { statusLanguage } from '../../shared/status-language';
import {
  attentionActionLabel,
  isCaptainAction,
  observedTime,
  taskKindLabel,
  timelineTypeLabel,
} from '../presentation';
import { TaskCard } from './TaskCard';

type WorkGroup = { label: string; empty: string; tasks: TaskView[] };

function taskNeedsOpenCaptain(task: TaskView, attention: AttentionItem[]): boolean {
  return attention.some((item) => item.taskUid === task.taskUid && item.status === 'open' && isCaptainAction(item, task));
}

function groups(tasks: TaskView[], attention: AttentionItem[]): WorkGroup[] {
  const buckets: Record<'needs' | 'progress' | 'next' | 'recent', TaskView[]> = {
    needs: [],
    progress: [],
    next: [],
    recent: [],
  };

  for (const task of tasks) {
    if (taskNeedsOpenCaptain(task, attention)) buckets.needs.push(task);
    else if (task.worker.state === 'failed' || task.queue.state === 'done') buckets.recent.push(task);
    else if (task.worker.state === 'paused' || task.queue.state === 'queued') buckets.next.push(task);
    else buckets.progress.push(task);
  }

  return [
    { label: 'Needs you', empty: 'Nothing needs your action right now.', tasks: buckets.needs },
    { label: 'In progress', empty: 'Nothing is underway.', tasks: buckets.progress },
    { label: 'Next', empty: 'Nothing is queued.', tasks: buckets.next },
    { label: 'Recent', empty: 'No recent completions are in the current baseline.', tasks: buckets.recent },
  ];
}

function ArtifactAction({
  artifact,
  task,
  onOpenArtifact,
}: {
  artifact: ArtifactRef;
  task: TaskView;
  onOpenArtifact: (artifact: ArtifactRef, task: TaskView) => void;
}) {
  const canOpen = artifact.state !== 'missing' && (artifact.kind === 'report' || Boolean(artifact.url));
  const kindLabel = artifact.kind === 'report' ? 'Report' : artifact.kind === 'pr' ? 'Pull request' : 'Local result';
  return (
    <li className="artifact-item">
      <button
        type="button"
        className="artifact-action"
        disabled={!canOpen}
        onClick={() => onOpenArtifact(artifact, task)}
      >
        <span>
          <strong>{artifact.label}</strong>
          {artifact.url ? <span className="artifact-url">{artifact.url}</span> : null}
        </span>
        <span>{kindLabel} / {artifact.state}</span>
      </button>
      {!canOpen ? <p className="support-note">{kindLabel} content is not available from this connection.</p> : null}
    </li>
  );
}

export function WorkRail({
  tasks,
  attention,
  referenceTime,
  selectedTask,
  onSelectTask,
  onBack,
  onOpenArtifact,
  onFocusTask,
  onReply,
  onTaskCardRef,
}: {
  tasks: TaskView[];
  attention: AttentionItem[];
  referenceTime: string;
  selectedTask: TaskView | undefined;
  onSelectTask: (task: TaskView) => void;
  onBack: () => void;
  onFocusTask: (task: TaskView) => void;
  onOpenArtifact: (artifact: ArtifactRef, task: TaskView) => void;
  onReply: (attention: AttentionItem) => void;
  onTaskCardRef: (taskUid: string, node: HTMLButtonElement | null) => void;
}) {
  if (selectedTask) {
    const status = statusLanguage(selectedTask);
    const selectedAttention = attention.filter((item) => item.taskUid === selectedTask.taskUid);
    const observed = observedTime(selectedTask.worker.observedAt, referenceTime);
    return (
      <aside className="work-rail task-detail" aria-labelledby="task-detail-heading">
        <button className="text-action back-action" type="button" onClick={onBack}>Back to Crew</button>
        <span className="eyebrow">{taskKindLabel(selectedTask.kind)}</span>
        <h2 id="task-detail-heading" tabIndex={-1}>{selectedTask.title}</h2>
        <p className="task-project">{selectedTask.project}</p>
        <time className="detail-time" dateTime={selectedTask.worker.observedAt} title={observed.absolute}>{observed.label}</time>

        <section className="detail-section" aria-labelledby="outcome-heading">
          <h3 id="outcome-heading">Outcome</h3>
          <div className={`outcome-block tone-${status.tone}`} role="status">
            <span className="status-mark" aria-hidden="true" />
            <strong>{status.label}</strong>
            <p>{status.detail}</p>
          </div>
        </section>

        {selectedAttention.map((item) => {
          const actionable = isCaptainAction(item, selectedTask);
          return (
            <section className="attention-panel" aria-labelledby={`${item.attentionId}-detail-heading`} key={item.attentionId}>
              <span className="eyebrow">{actionable ? "Captain's input" : 'Needs attention'}</span>
              <h3 id={`${item.attentionId}-detail-heading`}>{item.title}</h3>
              <p>{item.detail}</p>
              {actionable ? (
                <button type="button" disabled={item.status !== 'open'} onClick={() => onReply(item)}>
                  {attentionActionLabel(item)}
                </button>
              ) : <p className="support-note">Firstmate has this context and can advise on the next step.</p>}
            </section>
          );
        })}

        <section className="detail-section" aria-labelledby="artifact-heading">
          <h3 id="artifact-heading">Reports and results</h3>
          {selectedTask.artifacts.length > 0 ? (
            <ul className="artifact-list">
              {selectedTask.artifacts.map((artifact) => (
                <ArtifactAction artifact={artifact} task={selectedTask} onOpenArtifact={onOpenArtifact} key={artifact.artifactId} />
              ))}
            </ul>
          ) : <p className="empty-copy">No reports, pull requests, or local results are available yet.</p>}
        </section>

        <section className="detail-section" aria-labelledby="activity-heading">
          <h3 id="activity-heading">Activity</h3>
          {selectedTask.timeline.length === 0 ? (
            <p className="empty-copy">No task activity has been observed since Quarterdeck connected.</p>
          ) : (
            <details className="activity-details" open>
              <summary>{selectedTask.timeline.length} observed {selectedTask.timeline.length === 1 ? 'event' : 'events'}</summary>
              <ol className="timeline">
                {[...selectedTask.timeline].reverse().map((event) => (
                  <li key={event.eventId}>
                    <span className="timeline-type">{timelineTypeLabel(event.type)}</span>
                    <span>{event.summary}</span>
                    <time dateTime={event.observedAt} title={new Date(event.observedAt).toLocaleString()}>
                      Observed {new Date(event.observedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </time>
                  </li>
                ))}
              </ol>
            </details>
          )}
        </section>

        <section className="detail-section worker-inspection" aria-labelledby="inspect-heading">
          <h3 id="inspect-heading">Inspect worker</h3>
          {selectedTask.endpoint?.backend === 'cmux' ? (
            <button type="button" className="secondary-button" onClick={() => onFocusTask(selectedTask)}>Open task in cmux</button>
          ) : (
            <button type="button" className="secondary-button" disabled>Inspect worker in cmux</button>
          )}
          <p className="support-note">
            {selectedTask.endpoint?.backend === 'cmux'
              ? 'Focus uses the recorded Firstmate association and fails safely when cmux is unavailable or ambiguous.'
              : 'This worker is not associated with cmux. Crew state remains visible here.'}
          </p>
        </section>

        <details className="advanced-details">
          <summary>Advanced runtime and paths</summary>
          <dl>
            <div><dt>Task ID</dt><dd>{selectedTask.diagnostics.taskId}</dd></div>
            <div><dt>Type</dt><dd>{selectedTask.kind}</dd></div>
            <div><dt>Project</dt><dd>{selectedTask.project}</dd></div>
            <div><dt>Queue</dt><dd>{selectedTask.queue.state}{selectedTask.queue.reason ? ` / ${selectedTask.queue.reason}` : ''}</dd></div>
            <div><dt>Worker state</dt><dd>{selectedTask.worker.state}</dd></div>
            <div><dt>State source</dt><dd>{selectedTask.diagnostics.stateSource}</dd></div>
            <div><dt>Observed at</dt><dd>{new Date(selectedTask.diagnostics.stateObservedAt).toLocaleString()}</dd></div>
            <div><dt>Revision</dt><dd>{selectedTask.revision}</dd></div>
            <div><dt>Snapshot revision</dt><dd>{selectedTask.diagnostics.snapshotRevision}</dd></div>
            <div><dt>Runtime</dt><dd>{selectedTask.diagnostics.workerRuntime ?? 'Not reported'}</dd></div>
            <div><dt>Model</dt><dd>{selectedTask.diagnostics.model ?? 'Not reported'}</dd></div>
            <div><dt>Session provider</dt><dd>{selectedTask.diagnostics.sessionProvider ?? 'Not reported'}</dd></div>
            <div><dt>Worktree path</dt><dd>{selectedTask.diagnostics.worktreeDisplayPath ?? 'Not reported'}</dd></div>
            <div><dt>Report path</dt><dd>{selectedTask.diagnostics.reportDisplayPath ?? 'Not reported'}</dd></div>
          </dl>
          {selectedTask.consistency.length > 0 ? (
            <div className="consistency-note"><strong>Consistency notes</strong><ul>{selectedTask.consistency.map((note) => <li key={note}>{note}</li>)}</ul></div>
          ) : null}
        </details>
      </aside>
    );
  }

  return (
    <aside className="work-rail" aria-labelledby="work-heading">
      <div className="rail-heading">
        <div>
          <span className="eyebrow">Crew and Activity</span>
          <h2 id="work-heading">Crew</h2>
        </div>
      </div>
      {groups(tasks, attention).map((group) => (
        <section className="work-group" key={group.label} aria-labelledby={`group-${group.label.replace(' ', '-').toLowerCase()}`}>
          <h3 id={`group-${group.label.replace(' ', '-').toLowerCase()}`}>{group.label}</h3>
          {group.tasks.length === 0 ? (
            <p className="empty-copy">{group.empty}</p>
          ) : (
            <ul className="task-list">
              {group.tasks.map((task) => (
                <TaskCard
                  key={task.taskUid}
                  task={task}
                  needsAttention={taskNeedsOpenCaptain(task, attention)}
                  referenceTime={referenceTime}
                  onSelect={onSelectTask}
                  buttonRef={(node) => onTaskCardRef(task.taskUid, node)}
                />
              ))}
            </ul>
          )}
        </section>
      ))}
    </aside>
  );
}
