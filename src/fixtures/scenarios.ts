import type {
  AppSnapshot,
  ArtifactDocument,
  AttentionItem,
  ConversationMessage,
  PublicSettings,
  TaskTimelineEvent,
  TaskView,
} from '../shared/contracts';

export type ScenarioName =
  | 'idle'
  | 'one-worker'
  | 'two-workers'
  | 'needs-attention'
  | 'task-failure'
  | 'report-completion'
  | 'interruption'
  | 'restart-reconnect'
  | 'disconnected'
  | 'invalid-install'
  | 'long-content';

export const BASE_TIME = '2026-07-16T12:00:00.000Z';

export const defaultSettings: PublicSettings = {
  theme: 'system',
  textSize: 'default',
  notifications: {
    enabled: true,
    decisions: true,
    failures: true,
    artifacts: true,
    completions: true,
    hideDetail: false,
  },
};

const firstmateWelcome: ConversationMessage = {
  messageId: 'message-welcome',
  role: 'firstmate',
  status: 'complete',
  text: 'Ready. Describe the outcome you want, and I will coordinate the work while keeping decisions and results visible here.',
  createdAt: BASE_TIME,
};

function timeline(
  eventId: string,
  type: TaskTimelineEvent['type'],
  summary: string,
  minute: number,
  confidence: TaskTimelineEvent['confidence'] = 'reconciled',
): TaskTimelineEvent {
  return {
    eventId,
    type,
    summary,
    observedAt: new Date(Date.parse(BASE_TIME) + minute * 60_000).toISOString(),
    confidence,
  };
}

function makeTask(
  key: 'auth-review' | 'release-notes',
  overrides: Partial<Pick<TaskView, 'worker' | 'queue' | 'openConcerns' | 'artifacts' | 'timeline' | 'revision'>> = {},
): TaskView {
  const auth = key === 'auth-review';
  const observedAt = new Date(Date.parse(BASE_TIME) + (auth ? 120_000 : 180_000)).toISOString();
  const title = auth ? 'Review login failure reporting' : 'Trace release note generation';
  return {
    taskUid: `demo-home:${key}`,
    title,
    project: auth ? 'Atlas' : 'Beacon',
    kind: 'scout',
    queue: overrides.queue ?? { state: 'in-flight' },
    worker: overrides.worker ?? {
      state: 'working',
      source: 'run-step',
      detail: auth ? 'Comparing error paths and user-facing outcomes' : 'Checking the publication flow',
      observedAt,
    },
    openConcerns: overrides.openConcerns ?? [],
    artifacts: overrides.artifacts ?? [],
    timeline:
      overrides.timeline ??
      [
        timeline(`${key}:delegated`, 'delegated', 'Firstmate delegated this investigation', 1),
        timeline(`${key}:started`, 'worker-started', 'Independent work started', auth ? 2 : 3),
      ],
    diagnostics: {
      taskId: key,
      snapshotRevision: overrides.revision ?? `${key}-r1`,
      stateSource: overrides.worker?.source ?? 'run-step',
      stateObservedAt: overrides.worker?.observedAt ?? observedAt,
      workerRuntime: 'fixture-runtime',
      model: 'fixture-model',
      sessionProvider: 'fixture-session',
      worktreeDisplayPath: `/fixtures/projects/${key}`,
      reportDisplayPath: `/fixtures/data/${key}/report.md`,
    },
    consistency: [],
    revision: overrides.revision ?? `${key}-r1`,
  };
}

function baseSnapshot(): AppSnapshot {
  return {
    schema: 'qd.app-snapshot.v1',
    revision: 'snapshot-idle-r1',
    throughSeq: 0,
    generatedAt: BASE_TIME,
    connection: { state: 'ready', homeLabel: 'Demo workspace', ownership: 'owned' },
    conversation: {
      conversationId: 'conversation-demo',
      sessionState: 'idle',
      messages: [firstmateWelcome],
    },
    fleet: { sourceGeneratedAt: BASE_TIME, tasks: [] },
    attention: [],
    settings: structuredClone(defaultSettings),
    diagnostics: {
      mode: 'fake',
      health: 'healthy',
      adapter: 'deterministic-fake',
      lastEventSeq: 0,
      stateFileCount: 4,
      capabilities: ['structured-send', 'structured-events', 'structured-interrupt', 'conversation-resume'],
    },
  };
}

export function scenarioSnapshot(name: ScenarioName): AppSnapshot {
  const snapshot = baseSnapshot();
  if (name === 'idle') return snapshot;
  if (name === 'disconnected') {
    snapshot.connection = {
      state: 'disconnected',
      homeLabel: 'Demo workspace',
      error: { code: 'disconnected', message: 'The local Firstmate session is unavailable.', retryable: true },
    };
    snapshot.revision = 'snapshot-disconnected-r1';
    return snapshot;
  }
  if (name === 'invalid-install') {
    snapshot.connection = {
      state: 'error',
      error: {
        code: 'internal',
        message: 'No valid Firstmate installation was found in the configured location.',
        retryable: false,
        correlationId: 'fixture-install-not-found',
      },
    };
    snapshot.diagnostics.health = 'error';
    snapshot.revision = 'snapshot-invalid-install-r1';
    return snapshot;
  }

  const authTask = makeTask('auth-review');
  snapshot.fleet.tasks = [authTask];
  snapshot.revision = `snapshot-${name}-r1`;

  if (name === 'long-content') {
    const longSegment = 'quarterdeck-long-unbroken-content-'.repeat(24);
    authTask.title = `Review ${longSegment}`;
    authTask.project = `Atlas ${longSegment}`;
    authTask.worker.detail = `Comparing ${longSegment}`;
    snapshot.conversation.messages.push({
      messageId: 'message-long-content',
      role: 'firstmate',
      status: 'complete',
      text: `A deliberately long fixture verifies containment: ${longSegment}`,
      createdAt: new Date(Date.parse(BASE_TIME) + 60_000).toISOString(),
    });
    return snapshot;
  }

  if (name === 'one-worker') return snapshot;

  if (name === 'two-workers') {
    snapshot.fleet.tasks.push(
      makeTask('release-notes', {
        worker: {
          state: 'paused',
          source: 'status-log',
          detail: 'Waiting for the scheduled publication window',
          observedAt: new Date(Date.parse(BASE_TIME) + 180_000).toISOString(),
        },
        timeline: [
          timeline('release-notes:delegated', 'delegated', 'Firstmate delegated this investigation', 1),
          timeline('release-notes:wait', 'external-wait', 'Waiting for a scheduled publication window', 3, 'notification'),
        ],
      }),
    );
    return snapshot;
  }

  if (name === 'needs-attention') {
    const concern = {
      key: 'audience',
      verb: 'needs-decision' as const,
      audience: 'captain' as const,
      summary: 'Should the recommendation prioritize support teams or end users?',
    };
    authTask.worker = {
      state: 'parked',
      source: 'status-log',
      detail: 'A product decision is needed before the comparison can finish',
      observedAt: new Date(Date.parse(BASE_TIME) + 240_000).toISOString(),
    };
    authTask.openConcerns = [concern];
    authTask.timeline.push(
      timeline('auth-review:decision', 'decision-required', concern.summary, 4, 'notification'),
    );
    snapshot.attention = [attentionFor(authTask, concern.key, concern.summary)];
    return snapshot;
  }

  if (name === 'task-failure') {
    authTask.worker = {
      state: 'failed',
      source: 'run-step',
      detail: 'The fixture validation failed before a recommendation was produced',
      observedAt: new Date(Date.parse(BASE_TIME) + 300_000).toISOString(),
    };
    authTask.timeline.push(timeline('auth-review:failed', 'failed', 'Validation failed', 5, 'authoritative'));
    snapshot.attention = [
      {
        attentionId: 'attention-auth-review-failure',
        taskUid: authTask.taskUid,
        key: 'failure',
        kind: 'failure',
        status: 'open',
        title: 'The login reporting review failed',
        detail: 'Firstmate has the failure and can advise on a next step.',
      },
    ];
    return snapshot;
  }

  if (name === 'report-completion' || name === 'restart-reconnect') {
    completeTask(authTask, 6);
    snapshot.conversation.messages.push({
      messageId: 'message-summary',
      role: 'firstmate',
      status: 'complete',
      text: '**Recommendation:** keep one concise user-facing explanation and preserve the detailed failure category for support diagnostics. [Open the report](artifact:report-auth-review) for the evidence.',
      createdAt: new Date(Date.parse(BASE_TIME) + 420_000).toISOString(),
    });
    return snapshot;
  }

  snapshot.conversation.messages.push({
    messageId: 'message-interrupted',
    role: 'firstmate',
    status: 'aborted',
    text: 'The response was interrupted before completion.',
    createdAt: new Date(Date.parse(BASE_TIME) + 60_000).toISOString(),
  });
  return snapshot;
}

export function attentionFor(task: TaskView, key: string, detail: string): AttentionItem {
  return {
    attentionId: `attention-${task.diagnostics.taskId}-${key}`,
    taskUid: task.taskUid,
    key,
    kind: 'decision',
    status: 'open',
    title: 'Your input is needed',
    detail,
  };
}

export function completeTask(task: TaskView, minute = 6): void {
  const observedAt = new Date(Date.parse(BASE_TIME) + minute * 60_000).toISOString();
  task.queue = { state: 'done' };
  task.worker = {
    state: 'done',
    source: 'run-step',
    detail: 'Report delivered to Firstmate',
    observedAt,
  };
  task.artifacts = [
    {
      artifactId: 'report-auth-review',
      kind: 'report',
      state: 'completed',
      label: 'Login failure reporting recommendation',
    },
  ];
  task.timeline.push(timeline('auth-review:report', 'report-ready', 'Report available', minute, 'authoritative'));
  task.timeline.push(timeline('auth-review:complete', 'completed', 'Firstmate received the completed report', minute + 1));
  task.revision = 'auth-review-r-complete';
  task.diagnostics.snapshotRevision = task.revision;
}

export const reportDocuments: Record<string, ArtifactDocument> = {
  'report-auth-review': {
    artifactId: 'report-auth-review',
    format: 'markdown',
    state: 'completed',
    modifiedAt: new Date(Date.parse(BASE_TIME) + 360_000).toISOString(),
    markdown: `# Login failure reporting recommendation

## Finding

The current paths describe the same failure at different levels of detail. That makes the public message inconsistent and increases support effort.

## Recommendation

Use one concise explanation for people signing in, while retaining a structured failure category for support diagnostics.

\`\`\`text
Public: We could not sign you in. Check your details and try again.
Diagnostic category: credentials_rejected
\`\`\`

No code changes were made. See [the synthetic reference](https://example.com/quarterdeck-demo) for background.
`,
  },
};

export function createAuthTask(): TaskView {
  return makeTask('auth-review');
}
