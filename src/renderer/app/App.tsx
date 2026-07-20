import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ArtifactDocument,
  ArtifactRef,
  AttentionItem,
  ConnectionView,
  QuarterdeckBridge,
  SafeError,
  SendMessageInput,
  TaskView,
} from '../../shared/contracts';
import { statusLanguage } from '../../shared/status-language';
import { ConnectionSetup } from '../components/ConnectionSetup';
import {
  Conversation,
  type ComposerFeedback,
  type ConversationScrollState,
  type InterruptState,
} from '../components/Conversation';
import { DiagnosticsView } from '../components/DiagnosticsView';
import { MarkdownContent } from '../components/MarkdownContent';
import { SettingsView } from '../components/SettingsView';
import { WorkRail } from '../components/WorkRail';
import { isCaptainAction, matchingCaptainConcern } from '../presentation';
import { useQuarterdeck } from './use-quarterdeck';

type PrimaryView = 'conversation' | 'work' | 'settings' | 'diagnostics' | 'report';
type ReturnView = Exclude<PrimaryView, 'report'>;
type ReportContext = { artifactId: string; label: string; state?: ArtifactRef['state']; task?: TaskView };
type ReportState =
  | { status: 'loading'; context: ReportContext }
  | { status: 'ready'; context: ReportContext; document: ArtifactDocument }
  | { status: 'error'; context: ReportContext; error: SafeError };

function connectionLabel(state: ConnectionView['state']): string {
  if (state === 'ready') return 'Connected';
  if (state === 'connecting') return 'Connecting';
  if (state === 'observed-only') return 'Observed only';
  if (state === 'unconfigured') return 'Not configured';
  if (state === 'error') return 'Connection error';
  return 'Disconnected';
}

export function App({ bridge }: { bridge: QuarterdeckBridge }) {
  const { snapshot, error, resync } = useQuarterdeck(bridge);
  const [primaryView, setPrimaryView] = useState<PrimaryView>('conversation');
  const [selectedTaskUid, setSelectedTaskUid] = useState<string>();
  const [report, setReport] = useState<ReportState>();
  const [reportReturnView, setReportReturnView] = useState<ReturnView>('conversation');
  const [decisionRef, setDecisionRef] = useState<SendMessageInput['decisionRef']>();
  const [draft, setDraft] = useState('');
  const [dispatching, setDispatching] = useState(false);
  const [sendFeedback, setSendFeedback] = useState<ComposerFeedback>();
  const [interruptState, setInterruptState] = useState<InterruptState>();
  const [attentionOverrides, setAttentionOverrides] = useState<Record<string, 'sent-awaiting-confirmation' | 'uncertain'>>({});
  const [surfaceError, setSurfaceError] = useState<string>();
  const [retrying, setRetrying] = useState(false);
  const [keyboardAnnouncement, setKeyboardAnnouncement] = useState('');
  const reportHeading = useRef<HTMLHeadingElement>(null);
  const reportInvoker = useRef<HTMLElement | null>(null);
  const reportRequest = useRef(0);
  const taskInvokerUid = useRef<string | null>(null);
  const taskCardRefs = useRef(new Map<string, HTMLButtonElement>());
  const conversationScrollState = useRef<ConversationScrollState>(undefined);

  const selectedTask = useMemo(
    () => snapshot?.fleet.tasks.find((task) => task.taskUid === selectedTaskUid),
    [selectedTaskUid, snapshot?.fleet.tasks],
  );
  const attention = useMemo(
    () => snapshot?.attention.map((item) => {
      const override = attentionOverrides[item.attentionId];
      return override && item.status === 'open' ? { ...item, status: override } : item;
    }) ?? [],
    [attentionOverrides, snapshot?.attention],
  );
  const decisionItem = attention.find(
    (item) => item.taskUid === decisionRef?.taskUid && item.key === decisionRef.key,
  );
  const openAttentionCount = snapshot ? attention.filter((item) => {
    const task = snapshot.fleet.tasks.find((candidate) => candidate.taskUid === item.taskUid);
    return item.status === 'open' && isCaptainAction(item, task);
  }).length : 0;

  const closeTask = (): void => {
    const taskUid = taskInvokerUid.current;
    setSelectedTaskUid(undefined);
    setTimeout(() => {
      if (taskUid) taskCardRefs.current.get(taskUid)?.focus();
    }, 0);
  };

  useEffect(() => {
    if (!snapshot) return;
    document.documentElement.dataset.theme = snapshot.settings.theme;
    document.documentElement.dataset.textSize = snapshot.settings.textSize;
    document.documentElement.dataset.appReady = 'true';
  }, [snapshot]);

  useEffect(() => {
    if (report) reportHeading.current?.focus();
  }, [report]);

  useEffect(() => {
    if (!selectedTaskUid) return;
    setTimeout(() => document.getElementById('task-detail-heading')?.focus(), 0);
  }, [selectedTaskUid]);

  useEffect(() => {
    if (!snapshot) return;
    setAttentionOverrides((current) => {
      const next = Object.fromEntries(
        Object.entries(current).filter(([attentionId]) =>
          snapshot.attention.some((item) => item.attentionId === attentionId && item.status === 'open'),
        ),
      ) as Record<string, 'sent-awaiting-confirmation' | 'uncertain'>;
      return Object.keys(next).length === Object.keys(current).length ? current : next;
    });
  }, [snapshot?.attention]);

  useEffect(() => {
    const keyDown = (event: globalThis.KeyboardEvent): void => {
      const modifier = event.metaKey || event.ctrlKey;
      if (modifier && event.key === '1') {
        event.preventDefault();
        setPrimaryView('conversation');
      } else if (modifier && event.key === '2') {
        event.preventDefault();
        setPrimaryView('work');
      } else if (modifier && event.shiftKey && event.key.toLowerCase() === 'a') {
        event.preventDefault();
        const focusAttention = (): void => {
          const firstAttention = document.querySelector<HTMLButtonElement>('[data-needs-attention="true"]');
          if (firstAttention) firstAttention.focus();
          else setKeyboardAnnouncement('Nothing needs your attention right now.');
        };
        if (window.matchMedia?.('(max-width: 900px)').matches) {
          setPrimaryView('work');
          setTimeout(focusAttention, 0);
        } else focusAttention();
      } else if (modifier && event.key === ',') {
        event.preventDefault();
        setPrimaryView('settings');
      } else if (modifier && event.key === '[') {
        event.preventDefault();
        if (primaryView === 'report') {
          reportRequest.current += 1;
          setReport(undefined);
          setPrimaryView(reportReturnView);
          setTimeout(() => reportInvoker.current?.focus(), 0);
        } else if (primaryView === 'diagnostics') setPrimaryView('settings');
        else if (primaryView === 'settings' || primaryView === 'work') setPrimaryView('conversation');
        else if (selectedTaskUid) {
          closeTask();
        }
      } else if (event.key === 'Escape' && primaryView === 'report') {
        event.preventDefault();
        reportRequest.current += 1;
        setReport(undefined);
        setPrimaryView(reportReturnView);
        setTimeout(() => reportInvoker.current?.focus(), 0);
      }
    };
    window.addEventListener('keydown', keyDown);
    return () => window.removeEventListener('keydown', keyDown);
  }, [primaryView, reportReturnView, selectedTaskUid]);

  const retrySetup = async (): Promise<void> => {
    setRetrying(true);
    await resync();
    setRetrying(false);
  };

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

  const openExternalRef = useRef<(url: string) => Promise<void>>(null!);
  const openArtifactByIdRef = useRef<(artifactId: string) => void>(null!);
  const stableOpenExternal = useCallback((url: string) => openExternalRef.current(url), []);
  const stableOpenArtifactById = useCallback((artifactId: string) => openArtifactByIdRef.current(artifactId), []);

  if (!snapshot) {
    return <ConnectionSetup error={error} retrying={retrying} onRetry={() => void retrySetup()} />;
  }

  const hasSavedState = snapshot.conversation.messages.length > 0 || snapshot.fleet.tasks.length > 0;
  if (snapshot.connection.state === 'unconfigured' ||
    ((snapshot.connection.state === 'connecting' || snapshot.connection.state === 'error') && !hasSavedState)) {
    return (
      <ConnectionSetup
        connection={snapshot.connection}
        error={error}
        retrying={retrying}
        onRetry={() => void retrySetup()}
      />
    );
  }

  const connected = snapshot.connection.state === 'ready';
  const observedOnly = snapshot.connection.state === 'observed-only';
  const homeLabel = 'homeLabel' in snapshot.connection ? snapshot.connection.homeLabel : 'Not configured';
  const projects = [...new Set(snapshot.fleet.tasks.map((task) => task.project))];

  const openTask = (task: TaskView): void => {
    taskInvokerUid.current = task.taskUid;
    setSelectedTaskUid(task.taskUid);
    const narrow = window.matchMedia?.('(max-width: 900px)').matches ?? false;
    setPrimaryView(narrow ? 'work' : 'conversation');
  };

  const closeReport = (): void => {
    reportRequest.current += 1;
    setReport(undefined);
    setPrimaryView(reportReturnView);
    setTimeout(() => reportInvoker.current?.focus(), 0);
  };
  const openReport = async (
    artifactId: string,
    artifact?: ArtifactRef,
    task?: TaskView,
    existingContext?: ReportContext,
  ): Promise<void> => {
    const context: ReportContext = existingContext ?? {
      artifactId,
      label: artifact?.label ?? 'Report',
      ...(artifact ? { state: artifact.state } : {}),
      ...(task ? { task } : {}),
    };
    if (!existingContext) {
      reportInvoker.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (primaryView !== 'report') setReportReturnView(primaryView);
    }
    const requestId = ++reportRequest.current;
    setReport({ status: 'loading', context });
    setPrimaryView('report');
    setSurfaceError(undefined);
    try {
      const result = await bridge.readArtifact({ artifactId });
      if (requestId !== reportRequest.current) return;
      if (result.ok) setReport({ status: 'ready', context, document: result.value });
      else setReport({ status: 'error', context, error: result.error });
    } catch {
      if (requestId !== reportRequest.current) return;
      setReport({
        status: 'error',
        context,
        error: { code: 'internal', message: 'Quarterdeck could not read this report safely.', retryable: true },
      });
    }
  };

  const openExternal = async (url: string): Promise<void> => {
    setSurfaceError(undefined);
    try {
      const receipt = await bridge.openExternalHttps({ url, commandId: crypto.randomUUID() });
      if (receipt.status !== 'accepted') setSurfaceError(receipt.error.message);
    } catch {
      setSurfaceError('Quarterdeck could not open that link in your browser.');
    }
  };

  const openArtifact = (artifact: ArtifactRef, task: TaskView): void => {
    if (artifact.state === 'missing') {
      setSurfaceError('This result is no longer available at its recorded location.');
      return;
    }
    if (artifact.kind === 'report') {
      void openReport(artifact.artifactId, artifact, task);
      return;
    }
    if (artifact.url && /^https:\/\//i.test(artifact.url)) void openExternal(artifact.url);
    else setSurfaceError(`${artifact.label} cannot be opened from this connection.`);
  };

  const openArtifactById = (artifactId: string): void => {
    const task = snapshot.fleet.tasks.find((candidate) => candidate.artifacts.some((artifact) => artifact.artifactId === artifactId));
    const artifact = task?.artifacts.find((candidate) => candidate.artifactId === artifactId);
    if (artifact && task) openArtifact(artifact, task);
    else void openReport(artifactId);
  };

  openExternalRef.current = openExternal;
  openArtifactByIdRef.current = openArtifactById;

  const focusTask = async (task: TaskView): Promise<void> => {
    setSurfaceError(undefined);
    try {
      const result = await bridge.focusTask({ taskUid: task.taskUid, commandId: crypto.randomUUID() });
      if (!result.ok) setSurfaceError(result.error.message);
      else if (result.value.status !== 'focused') setSurfaceError(result.value.reason);
    } catch {
      setSurfaceError('Quarterdeck could not focus this worker in cmux. Crew state remains available here.');
    }
  };

  const reply = (item: AttentionItem): void => {
    const task = snapshot.fleet.tasks.find((candidate) => candidate.taskUid === item.taskUid);
    const concern = matchingCaptainConcern(item, task);
    if (!concern) {
      setSurfaceError('Firstmate has not provided a reply reference for this item. Review the task for the next step.');
      return;
    }
    setDecisionRef({ taskUid: item.taskUid, key: item.key, verb: concern.verb });
    setPrimaryView('conversation');
  };

  const handleDecision = (outcome: 'accepted' | 'uncertain' | 'cancelled'): void => {
    if (outcome !== 'cancelled' && decisionItem) {
      setAttentionOverrides((current) => ({
        ...current,
        [decisionItem.attentionId]: outcome === 'accepted' ? 'sent-awaiting-confirmation' : 'uncertain',
      }));
    }
    setDecisionRef(undefined);
  };

  const reconnect = async (): Promise<void> => {
    if (retrying) return;
    setRetrying(true);
    setSurfaceError(undefined);
    try {
      const result = await bridge.retryConnection();
      if (result.ok) await resync();
      else setSurfaceError(result.error.message);
    } catch {
      setSurfaceError('Quarterdeck could not reconnect. Saved state remains visible.');
    } finally {
      setRetrying(false);
    }
  };

  const connectionError = snapshot.connection.state === 'disconnected' || snapshot.connection.state === 'error'
    ? snapshot.connection.error
    : error;
  const showingSavedState = snapshot.diagnostics.health === 'stale';
  const showConnectionNotice = !connected || showingSavedState || Boolean(error);

  const workRail = (
    <WorkRail
      tasks={snapshot.fleet.tasks}
      attention={attention}
      referenceTime={snapshot.generatedAt}
      selectedTask={selectedTask}
      onSelectTask={openTask}
      onBack={closeTask}
      onOpenArtifact={openArtifact}
      onFocusTask={(task) => void focusTask(task)}
      onReply={reply}
      onTaskCardRef={(taskUid, node) => {
        if (node) taskCardRefs.current.set(taskUid, node);
        else taskCardRefs.current.delete(taskUid);
      }}
    />
  );

  return (
    <div className="app-shell">
      <aside className="context-rail" aria-label="Context and navigation">
        <div className="context-top">
          <span className="wordmark">Quarterdeck</span>
          <div className="home-context">
            <span className="eyebrow">Firstmate home</span>
            <strong title={homeLabel}>{homeLabel}</strong>
            <span className={`connection-label ${connected ? 'connected' : ''}`}>
              <span className="status-mark" aria-hidden="true" />
              {connectionLabel(snapshot.connection.state)}
            </span>
          </div>
          <div className="project-context">
            <span className="eyebrow">Projects</span>
            {projects.length > 0 ? <ul>{projects.map((project) => <li key={project}>{project}</li>)}</ul> : <span>No projects registered</span>}
          </div>
        </div>
        <nav aria-label="Primary">
          <button type="button" aria-label="Conversation" title="Conversation" aria-current={primaryView === 'conversation' ? 'page' : undefined} onClick={() => setPrimaryView('conversation')}>
            <span className="nav-short" aria-hidden="true">01</span><span>Conversation</span>
          </button>
          <button
            type="button"
            aria-label={openAttentionCount > 0 ? `Crew, ${openAttentionCount} ${openAttentionCount === 1 ? 'item needs' : 'items need'} attention` : 'Crew'}
            title="Crew"
            aria-current={primaryView === 'work' ? 'page' : undefined}
            onClick={() => setPrimaryView('work')}
          >
            <span className="nav-short" aria-hidden="true">02</span><span>Crew</span>
            {openAttentionCount > 0 ? <span className="attention-count" aria-hidden="true">{openAttentionCount}</span> : null}
          </button>
        </nav>
        <button className="settings-link" type="button" aria-current={primaryView === 'settings' || primaryView === 'diagnostics' ? 'page' : undefined} onClick={() => setPrimaryView('settings')}>
          Settings
        </button>
      </aside>

      {showConnectionNotice ? (
        <div className={`connection-banner ${connectionError ? 'banner-error' : ''}`} role={connectionError ? 'alert' : 'status'}>
          <span>
             <strong>{showingSavedState ? 'Showing saved state' : snapshot.connection.state === 'connecting' ? 'Reconnecting to Firstmate' : observedOnly ? 'External Firstmate session detected' : connected ? 'Live updates are unavailable' : 'Firstmate is disconnected'}</strong>
             <span>{connectionError?.message ?? (showingSavedState ? `Last updated ${new Date(snapshot.generatedAt).toLocaleString()}.` : observedOnly ? 'Quarterdeck will observe Crew state without starting or sending through another primary.' : 'Conversation is temporarily unavailable. Crew state remains visible.')}</span>
          </span>
          {connectionError?.retryable ? <button type="button" disabled={retrying} onClick={() => void reconnect()}>{retrying ? 'Reconnecting...' : 'Reconnect'}</button> : null}
          {!connectionError && showingSavedState ? <button type="button" disabled={retrying} onClick={() => void retrySetup()}>{retrying ? 'Refreshing...' : 'Refresh'}</button> : null}
        </div>
      ) : null}

      <main className={`primary-region view-${primaryView}`}>
        {primaryView === 'settings' ? (
          <SettingsView
            bridge={bridge}
            settings={snapshot.settings}
            connection={snapshot.connection}
            diagnostics={snapshot.diagnostics}
            onClose={() => setPrimaryView('conversation')}
            onOpenDiagnostics={() => setPrimaryView('diagnostics')}
          />
        ) : primaryView === 'diagnostics' ? (
          <DiagnosticsView diagnostics={snapshot.diagnostics} connection={snapshot.connection} onClose={() => setPrimaryView('settings')} />
        ) : primaryView === 'report' && report ? (
          <section className="document-view report-view" aria-labelledby="report-heading" aria-busy={report.status === 'loading'}>
            <button className="text-action back-action" type="button" onClick={closeReport}>
              Back to {reportReturnView === 'work' ? 'Crew' : reportReturnView}
            </button>
            {report.status === 'loading' ? (
              <div className="document-state">
                <span className="eyebrow">Reports</span>
                <h1 id="report-heading" ref={reportHeading} tabIndex={-1}>Opening report</h1>
                <p className="busy-line" role="status"><span className="busy-indicator" aria-hidden="true" /> Reading validated local Markdown</p>
              </div>
            ) : report.status === 'error' ? (
              <div className="document-state">
                <span className="eyebrow">Reports</span>
                <h1 id="report-heading" ref={reportHeading} tabIndex={-1}>Report unavailable</h1>
                <p className="field-error" role="alert">{report.error.message}</p>
                <p>Your task and conversation context remain available.</p>
                {report.error.retryable ? <button type="button" onClick={() => void openReport(report.context.artifactId, undefined, undefined, report.context)}>Try report again</button> : null}
              </div>
            ) : (
              <>
                <span className="eyebrow">{report.document.state} report</span>
                <h1 id="report-heading" ref={reportHeading} tabIndex={-1}>{report.context.label}</h1>
                <p className="document-meta">
                  {report.context.task ? `${report.context.task.project} / ${statusLanguage(report.context.task).label} / ` : ''}
                  Updated <time dateTime={report.document.modifiedAt}>{new Date(report.document.modifiedAt).toLocaleString()}</time>
                </p>
                <MarkdownContent
                  markdown={report.document.markdown}
                  demoteHeadings
                  onOpenArtifact={stableOpenArtifactById}
                  onOpenHttps={stableOpenExternal}
                />
              </>
            )}
          </section>
        ) : primaryView === 'work' ? (
          <section className="mobile-work-view" aria-labelledby="crew-view-heading">
            <header className="mobile-document-header"><span className="eyebrow">Crew and Activity</span><h1 id="crew-view-heading">Crew</h1></header>
            {workRail}
          </section>
        ) : (
          <Conversation
            bridge={bridge}
            conversation={snapshot.conversation}
            tasks={snapshot.fleet.tasks}
            attention={attention}
            connected={connected}
            draft={draft}
            dispatching={dispatching}
            {...(sendFeedback ? { sendFeedback } : {})}
            {...(interruptState ? { interruptState } : {})}
            {...(decisionRef ? { decisionRef } : {})}
            {...(decisionItem ? { decisionItem } : {})}
            onDraftChange={setDraft}
            onDispatchingChange={setDispatching}
            onFeedbackChange={setSendFeedback}
            onInterruptChange={setInterruptState}
            onDecisionHandled={handleDecision}
            onOpenTask={openTask}
            onReply={reply}
            onOpenArtifact={stableOpenArtifactById}
            onOpenHttps={stableOpenExternal}
            scrollState={conversationScrollState}
          />
        )}
        {surfaceError ? <div className="toast-error" role="alert"><span>{surfaceError}</span><button type="button" className="text-action" onClick={() => setSurfaceError(undefined)}>Dismiss</button></div> : null}
        <div className="sr-only" aria-live="polite">{keyboardAnnouncement}</div>
      </main>

      {primaryView !== 'work' ? <div className="desktop-work-rail">{workRail}</div> : null}
    </div>
  );
}
