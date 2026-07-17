import { useEffect, useMemo, useState } from 'react';
import type { ArtifactDocument, ArtifactRef, AttentionItem, QuarterdeckBridge, SendMessageInput, TaskView } from '../../shared/contracts';
import { Conversation } from '../components/Conversation';
import { MarkdownContent } from '../components/MarkdownContent';
import { SettingsView } from '../components/SettingsView';
import { WorkRail } from '../components/WorkRail';
import { useQuarterdeck } from './use-quarterdeck';

type PrimaryView = 'conversation' | 'work' | 'settings' | 'report';

export function App({ bridge }: { bridge: QuarterdeckBridge }) {
  const { snapshot, error, resync } = useQuarterdeck(bridge);
  const [primaryView, setPrimaryView] = useState<PrimaryView>('conversation');
  const [selectedTaskUid, setSelectedTaskUid] = useState<string>();
  const [report, setReport] = useState<ArtifactDocument>();
  const [reportError, setReportError] = useState<string>();
  const [decisionRef, setDecisionRef] = useState<SendMessageInput['decisionRef']>();

  const selectedTask = useMemo(
    () => snapshot?.fleet.tasks.find((task) => task.taskUid === selectedTaskUid),
    [selectedTaskUid, snapshot?.fleet.tasks],
  );

  useEffect(() => {
    if (!snapshot) return;
    document.documentElement.dataset.theme = snapshot.settings.theme;
    document.documentElement.dataset.textSize = snapshot.settings.textSize;
    document.documentElement.dataset.appReady = 'true';
  }, [snapshot]);

  useEffect(() => {
    const keyDown = (event: globalThis.KeyboardEvent): void => {
      const modifier = event.metaKey || event.ctrlKey;
      if (modifier && event.key === '1') {
        event.preventDefault();
        setPrimaryView('conversation');
      }
      if (modifier && event.key === '2') {
        event.preventDefault();
        setPrimaryView('work');
      }
      if (modifier && event.key === ',') {
        event.preventDefault();
        setPrimaryView('settings');
      }
      if (modifier && event.key === '[') {
        event.preventDefault();
        setPrimaryView('conversation');
        setReport(undefined);
      }
    };
    window.addEventListener('keydown', keyDown);
    return () => window.removeEventListener('keydown', keyDown);
  }, []);

  useEffect(
    () =>
      bridge.onNotificationActivation((target) => {
        if (target.kind === 'task') {
          setSelectedTaskUid(target.taskUid);
          setPrimaryView('work');
        } else setPrimaryView('conversation');
      }),
    [bridge],
  );

  if (!snapshot) {
    return (
      <main className="setup-state">
        <div>
          <span className="wordmark">Quarterdeck</span>
          <h1>{error ? 'Quarterdeck could not connect' : 'Connecting to Firstmate'}</h1>
          <p>{error?.message ?? 'Loading saved conversation and work state...'}</p>
          {error?.retryable ? <button type="button" onClick={() => void resync()}>Try again</button> : null}
        </div>
      </main>
    );
  }

  const connected = snapshot.connection.state === 'ready';
  const openTask = (task: TaskView): void => {
    setSelectedTaskUid(task.taskUid);
    setPrimaryView('work');
  };
  const openReport = async (artifactId: string): Promise<void> => {
    setReportError(undefined);
    const result = await bridge.readArtifact({ artifactId });
    if (result.ok) {
      setReport(result.value);
      setPrimaryView('report');
    } else setReportError(result.error.message);
  };
  const openArtifact = async (artifact: ArtifactRef): Promise<void> => {
    if (artifact.url) {
      const receipt = await bridge.openExternalHttps({ url: artifact.url, commandId: crypto.randomUUID() });
      if (receipt.status !== 'accepted') setReportError(receipt.error.message);
      return;
    }
    await openReport(artifact.artifactId);
  };
  const focusTask = async (task: TaskView): Promise<void> => {
    setReportError(undefined);
    const result = await bridge.focusTask({ taskUid: task.taskUid, commandId: crypto.randomUUID() });
    if (!result.ok) setReportError(result.error.message);
    else if (result.value.status !== 'focused') setReportError(result.value.reason);
  };
  const reply = (item: AttentionItem): void => {
    const task = snapshot.fleet.tasks.find((candidate) => candidate.taskUid === item.taskUid);
    const concern = task?.openConcerns.find((candidate) => candidate.key === item.key);
    setDecisionRef({ taskUid: item.taskUid, key: item.key, verb: concern?.verb ?? 'needs-decision' });
    setPrimaryView('conversation');
  };

  return (
    <div className="app-shell">
      <aside className="context-rail" aria-label="Context and navigation">
        <div>
          <span className="wordmark">Quarterdeck</span>
          <div className="home-context">
            <span className="eyebrow">Firstmate home</span>
            <strong>{'homeLabel' in snapshot.connection ? snapshot.connection.homeLabel : 'Not configured'}</strong>
            <span className={`connection-label ${connected ? 'connected' : ''}`}>
              <span className="status-mark" aria-hidden="true" />
              {connected ? 'Connected' : 'Disconnected'}
            </span>
          </div>
        </div>
        <nav aria-label="Primary">
          <button type="button" aria-current={primaryView === 'conversation' ? 'page' : undefined} onClick={() => setPrimaryView('conversation')}>
            <span className="nav-short" aria-hidden="true">01</span><span>Conversation</span>
          </button>
          <button type="button" aria-current={primaryView === 'work' ? 'page' : undefined} onClick={() => setPrimaryView('work')}>
            <span className="nav-short" aria-hidden="true">02</span><span>Work</span>
            {snapshot.attention.length > 0 ? <span className="attention-count">{snapshot.attention.length}</span> : null}
          </button>
        </nav>
        <button className="settings-link" type="button" aria-current={primaryView === 'settings' ? 'page' : undefined} onClick={() => setPrimaryView('settings')}>
          Settings
        </button>
      </aside>

      {!connected ? (
        <div className="connection-banner" role="status">
          Conversation is disconnected. Saved work remains visible.
          <button type="button" onClick={() => void bridge.retryConnection()}>Reconnect</button>
        </div>
      ) : null}

      <main className={`primary-region view-${primaryView}`}>
        {primaryView === 'settings' ? (
          <SettingsView bridge={bridge} settings={snapshot.settings} onClose={() => setPrimaryView('conversation')} />
        ) : primaryView === 'report' && report ? (
          <section className="document-view report-view" aria-labelledby="report-heading">
            <button className="text-action back-action" type="button" onClick={() => setPrimaryView('conversation')}>Back to conversation</button>
            <span className="eyebrow">Completed report</span>
            <h1 id="report-heading">Report</h1>
            <p className="document-meta">Local Markdown, updated {new Date(report.modifiedAt).toLocaleString()}</p>
            <MarkdownContent
              markdown={report.markdown}
              onOpenHttps={(url) => void bridge.openExternalHttps({ url, commandId: crypto.randomUUID() })}
            />
          </section>
        ) : primaryView === 'work' ? (
          <div className="mobile-work-view">
            <WorkRail
              tasks={snapshot.fleet.tasks}
              attention={snapshot.attention}
              selectedTask={selectedTask}
              onSelectTask={openTask}
              onBack={() => setSelectedTaskUid(undefined)}
              onOpenArtifact={(artifact) => void openArtifact(artifact)}
              onFocusTask={(task) => void focusTask(task)}
              onReply={reply}
            />
          </div>
        ) : (
          <Conversation
            bridge={bridge}
            conversation={snapshot.conversation}
            tasks={snapshot.fleet.tasks}
            attention={snapshot.attention}
            connected={connected}
            decisionRef={decisionRef}
            onDecisionHandled={() => setDecisionRef(undefined)}
            onOpenTask={openTask}
            onReply={reply}
          />
        )}
        {reportError ? <div className="toast-error" role="alert">{reportError}</div> : null}
      </main>

      <div className="desktop-work-rail">
        <WorkRail
          tasks={snapshot.fleet.tasks}
          attention={snapshot.attention}
          selectedTask={selectedTask}
          onSelectTask={(task) => setSelectedTaskUid(task.taskUid)}
          onBack={() => setSelectedTaskUid(undefined)}
          onOpenArtifact={(artifact) => void openArtifact(artifact)}
          onFocusTask={(task) => void focusTask(task)}
          onReply={reply}
        />
      </div>
    </div>
  );
}
