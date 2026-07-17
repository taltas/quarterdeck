import { createHash } from 'node:crypto';
import { watch, type FSWatcher } from 'node:fs';
import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { fleetViewSchema, type FleetView, type TaskView } from '../../shared/contracts';
import type { FleetSnapshotSource as FleetSnapshotSourceContract } from '../../shared/adapters';
import { AtomicJsonStore } from '../persistence/atomic-store';
import { SpawnCommandRunner, safeChildEnvironment, type CommandRunner } from './command';
import type { ValidatedInstallation } from './installation';
import { Redactor } from './redaction';

const nullableText = z.string().nullable().optional();
const rawPathSchema = z.object({ path: nullableText, present: z.boolean() }).passthrough();
const backlogRecordSchema = z
  .object({
    order: z.number().int().optional(),
    state: z.enum(['in_flight', 'queued', 'done']).nullable(),
    structured: z.boolean(),
    id: nullableText,
    title: nullableText,
    repo: nullableText,
    kind: nullableText,
    hold_reason: nullableText,
    blocked_reason: nullableText,
    raw: z.string().optional(),
  })
  .passthrough();
const currentStateSchema = z
  .object({
    state: z.enum(['working', 'parked', 'done', 'blocked', 'paused', 'failed', 'unknown']),
    source: z.enum(['run-step', 'pane', 'status-log', 'none']),
    detail: z.string().optional().nullable(),
    observed_at: z.string().datetime({ offset: true }),
  })
  .passthrough();
const rawTaskSchema = z
  .object({
    id: z.string().trim().min(1),
    kind: z.string(),
    harness: z.string(),
    mode: z.string(),
    yolo: z.string(),
    project: z.string(),
    backend: z.string(),
    paths: z
      .object({
        meta: rawPathSchema,
        status_log: rawPathSchema,
        worktree: rawPathSchema,
        home: rawPathSchema,
        report: rawPathSchema,
      })
      .passthrough(),
    current_state: currentStateSchema,
    endpoint: z
      .object({
        target: nullableText,
        exists: z.boolean().nullable(),
        agent_alive: z.enum(['alive', 'dead', 'unknown', 'not_checked']),
        observed_at: z.string().datetime({ offset: true }),
      })
      .passthrough(),
    pr: z.object({ url: nullableText }).passthrough(),
    hints: z
      .object({
        open_decisions: z.array(
          z.object({ key: z.string(), verb: z.enum(['needs-decision', 'blocked']), summary: z.string() }).passthrough(),
        ),
        scout_report_present: z.boolean(),
      })
      .passthrough(),
    backlog: backlogRecordSchema.nullable(),
  })
  .passthrough();
const rawFleetSchema = z
  .object({
    schema: z.literal('fm-fleet-snapshot.v1'),
    generated: z.string().datetime({ offset: true }),
    fm_home: z.string().trim().min(1),
    roots: z
      .object({ fm_root: z.string(), state: z.string(), data: z.string(), config: z.string(), projects: z.string() })
      .passthrough(),
    backlog: z.object({ path: z.string(), present: z.boolean(), records: z.array(backlogRecordSchema) }).passthrough(),
    tasks: z.array(rawTaskSchema),
    scout_reports: z.array(z.object({ id: z.string(), path: z.string(), kind: z.string().optional() }).passthrough()),
    secondmate_current: z.unknown(),
    secondmate_landed: z.unknown(),
    secondmate_guidance: z.unknown(),
  })
  .passthrough();
type RawFleet = z.infer<typeof rawFleetSchema>;
type RawTask = z.infer<typeof rawTaskSchema>;
type BacklogRecord = z.infer<typeof backlogRecordSchema>;

export const taskAssociationSchema = z
  .object({
    taskUid: z.string(),
    taskId: z.string(),
    backend: z.string(),
    target: z.string().nullable(),
    expectedTitle: z.string(),
    reportPath: z.string().nullable(),
  })
  .strict();
export type TaskAssociation = z.infer<typeof taskAssociationSchema>;

const fleetCacheSchema = z
  .object({
    schema: z.literal('qd.fleet-cache.v1'),
    homeHash: z.string(),
    codeRootHash: z.string(),
    semanticRevision: z.string(),
    fleet: fleetViewSchema,
    associations: z.record(z.string(), taskAssociationSchema),
  })
  .strict();
type FleetCache = z.infer<typeof fleetCacheSchema>;

export type FleetSnapshotErrorCode =
  | 'snapshot-timeout'
  | 'snapshot-output-limit'
  | 'snapshot-exit'
  | 'snapshot-json'
  | 'snapshot-schema'
  | 'snapshot-home-mismatch'
  | 'snapshot-roots-mismatch';

export class FleetSnapshotError extends Error {
  constructor(readonly code: FleetSnapshotErrorCode, message: string) {
    super(message);
    this.name = 'FleetSnapshotError';
  }
}

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, child]) => `${JSON.stringify(key)}:${stable(child)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function cleanText(redactor: Redactor, value: string | null | undefined, fallback: string): string {
  const cleaned = redactor
    .redactText(value ?? '', 2_000)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, '')
    .trim();
  return cleaned || fallback;
}

function safeUrl(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const parsed = new URL(raw);
    if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
}

async function canonical(candidate: string): Promise<string> {
  return realpath(candidate);
}

export class FirstmateFleetSnapshotSource implements FleetSnapshotSourceContract {
  private cache: FleetCache | undefined;
  private health: { state: 'healthy' | 'stale' | 'error'; message?: string } = { state: 'error', message: 'No snapshot yet.' };
  private watchers: FSWatcher[] = [];
  private interval: NodeJS.Timeout | undefined;
  private inFlight: Promise<FleetView | undefined> | undefined;
  private refreshQueued = false;
  private listener: ((fleet: FleetView) => void) | undefined;
  private disposed = false;

  constructor(
    private readonly installation: ValidatedInstallation,
    private readonly store: AtomicJsonStore,
    private readonly options: {
      runner?: CommandRunner;
      environment?: NodeJS.ProcessEnv;
      timeoutMs?: number;
      maxOutputBytes?: number;
      refreshIntervalMs?: number;
      redactor?: Redactor;
    } = {},
  ) {}

  async initialize(): Promise<void> {
    await this.store.initialize();
    let saved: FleetCache | undefined;
    try {
      saved = await this.store.read('fleet-cache.v1.json', fleetCacheSchema);
    } catch {
      saved = undefined;
    }
    if (
      saved &&
      saved.homeHash === hash(this.installation.home) &&
      saved.codeRootHash === hash(this.installation.codeRoot)
    ) {
      this.cache = saved;
      this.health = { state: 'stale', message: 'Showing the last accepted fleet snapshot.' };
    }
  }

  read(): FleetView | undefined {
    return this.cache ? structuredClone(this.cache.fleet) : undefined;
  }

  associations(): Readonly<Record<string, TaskAssociation>> {
    return this.cache?.associations ?? {};
  }

  getHealth(): { state: 'healthy' | 'stale' | 'error'; message?: string } {
    return { ...this.health };
  }

  async start(listener: (fleet: FleetView) => void): Promise<void> {
    this.listener = listener;
    this.installWatchers();
    await this.refresh();
    if (this.disposed) return;
    this.interval = setInterval(() => void this.refresh(), this.options.refreshIntervalMs ?? 30_000);
    this.interval.unref();
  }

  refresh(): Promise<FleetView | undefined> {
    this.refreshQueued = true;
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.refreshLoop().finally(() => {
      this.inFlight = undefined;
    });
    return this.inFlight;
  }

  dispose(): void {
    this.disposed = true;
    if (this.interval) clearInterval(this.interval);
    for (const watcher of this.watchers) watcher.close();
    this.watchers = [];
    this.listener = undefined;
  }

  private async refreshLoop(): Promise<FleetView | undefined> {
    while (this.refreshQueued && !this.disposed) {
      this.refreshQueued = false;
      try {
        const next = await this.executeSnapshot();
        const changed = next.semanticRevision !== this.cache?.semanticRevision;
        await this.store.write('fleet-cache.v1.json', next, fleetCacheSchema);
        this.cache = next;
        if (changed) this.listener?.(structuredClone(next.fleet));
        this.health = { state: 'healthy' };
      } catch (error) {
        const message = error instanceof FleetSnapshotError ? error.message : 'The fleet snapshot is unavailable.';
        this.health = this.cache ? { state: 'stale', message } : { state: 'error', message };
      }
    }
    return this.read();
  }

  private installWatchers(): void {
    for (const directory of [path.join(this.installation.home, 'state'), path.join(this.installation.home, 'data')]) {
      try {
        const watcher = watch(directory, { persistent: false }, () => void this.refresh());
        watcher.on('error', () => {
          this.health = this.cache
            ? { state: 'stale', message: 'A filesystem hint was lost; periodic reconciliation remains active.' }
            : { state: 'error', message: 'The Firstmate home cannot currently be observed.' };
          void this.refresh();
        });
        this.watchers.push(watcher);
      } catch {
        this.health = this.cache
          ? { state: 'stale', message: 'Filesystem hints are unavailable; periodic reconciliation remains active.' }
          : { state: 'error', message: 'The Firstmate home cannot currently be observed.' };
      }
    }
  }

  private async executeSnapshot(): Promise<FleetCache> {
    const runner = this.options.runner ?? new SpawnCommandRunner();
    let result;
    try {
      result = await runner.run({
        executable: this.installation.snapshotExecutable,
        args: ['--json'],
        cwd: this.installation.codeRoot,
        env: safeChildEnvironment(this.options.environment ?? process.env, {
          FM_HOME: this.installation.home,
          FM_PROJECTS_OVERRIDE: this.installation.projectsDirectory,
        }),
        timeoutMs: this.options.timeoutMs ?? 15_000,
        maxOutputBytes: this.options.maxOutputBytes ?? 4_194_304,
      });
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
      if (code === 'timed-out') throw new FleetSnapshotError('snapshot-timeout', 'The fleet snapshot timed out.');
      if (code === 'output-limit') {
        throw new FleetSnapshotError('snapshot-output-limit', 'The fleet snapshot exceeded the safe output limit.');
      }
      throw new FleetSnapshotError('snapshot-exit', 'The fleet snapshot command failed.');
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(result.stdout) as unknown;
    } catch {
      throw new FleetSnapshotError('snapshot-json', 'The fleet snapshot did not return valid JSON.');
    }
    const validated = rawFleetSchema.safeParse(parsed);
    if (!validated.success) {
      throw new FleetSnapshotError('snapshot-schema', 'The fleet snapshot schema is not compatible with Quarterdeck.');
    }
    await this.validateRoots(validated.data);
    return this.normalize(validated.data);
  }

  private async validateRoots(raw: RawFleet): Promise<void> {
    try {
      if ((await canonical(raw.fm_home)) !== this.installation.home) {
        throw new FleetSnapshotError('snapshot-home-mismatch', 'The fleet snapshot reported a different Firstmate home.');
      }
      const expected = {
        fm_root: this.installation.codeRoot,
        state: path.join(this.installation.home, 'state'),
        data: path.join(this.installation.home, 'data'),
        config: path.join(this.installation.home, 'config'),
        projects: this.installation.projectsDirectory,
      };
      for (const [key, value] of Object.entries(expected)) {
        if ((await canonical(raw.roots[key as keyof typeof raw.roots] as string)) !== (await canonical(value))) {
          throw new FleetSnapshotError('snapshot-roots-mismatch', 'The fleet snapshot reported unexpected home roots.');
        }
      }
    } catch (error) {
      if (error instanceof FleetSnapshotError) throw error;
      throw new FleetSnapshotError('snapshot-roots-mismatch', 'The fleet snapshot roots could not be validated.');
    }
  }

  private async normalize(raw: RawFleet): Promise<FleetCache> {
    const redactor = this.options.redactor ?? new Redactor({ privatePaths: [this.installation.home, this.installation.codeRoot] });
    const homeId = hash(this.installation.home).slice(0, 16);
    let marker = '';
    try {
      marker = (await readFile(path.join(this.installation.home, '.fm-secondmate-home'), 'utf8')).trim();
    } catch {
      // A primary home has no secondmate marker.
    }
    const homePrefix = marker ? `2ndmate-${marker}` : 'firstmate';
    const homeTag = `${homePrefix}-${hash(this.installation.codeRoot).slice(0, 8)}`;

    const runtimeById = new Map<string, RawTask>();
    for (const task of raw.tasks) if (!runtimeById.has(task.id)) runtimeById.set(task.id, task);
    const backlogById = new Map<string, BacklogRecord>();
    const duplicateBacklog = new Set<string>();
    for (const record of raw.backlog.records) {
      if (!record.structured || !record.id) continue;
      if (backlogById.has(record.id)) duplicateBacklog.add(record.id);
      else backlogById.set(record.id, record);
    }
    const reportsById = new Map(raw.scout_reports.map((report) => [report.id, report]));
    const ids = [...new Set([...runtimeById.keys(), ...backlogById.keys(), ...reportsById.keys()])].sort();
    const associations: Record<string, TaskAssociation> = {};
    const tasks: TaskView[] = [];

    for (const id of ids) {
      const runtime = runtimeById.get(id);
      const backlog = backlogById.get(id) ?? runtime?.backlog ?? undefined;
      const report = reportsById.get(id);
      const taskUid = `${homeId}:${id}`;
      const reportPath = runtime?.paths.report.present
        ? runtime.paths.report.path ?? null
        : report?.path ?? null;
      const queueState =
        backlog?.state === 'in_flight'
          ? 'in-flight'
          : backlog?.state === 'queued'
            ? 'queued'
            : backlog?.state === 'done'
              ? 'done'
              : 'absent';
      const workerState = runtime?.current_state.state ?? 'absent';
      const workerSource = runtime?.current_state.source ?? 'absent';
      const observedAt = runtime?.current_state.observed_at ?? raw.generated;
      const concerns = (runtime?.hints.open_decisions ?? []).map((concern) => ({
        key: cleanText(redactor, concern.key, 'default'),
        verb: concern.verb,
        audience: concern.verb === 'needs-decision' ? ('captain' as const) : ('firstmate' as const),
        summary: cleanText(redactor, concern.summary, 'Firstmate reported an open concern.'),
      }));
      const artifacts: TaskView['artifacts'] = [];
      if (reportPath) {
        artifacts.push({
          artifactId: `report-${homeId}-${id}`,
          kind: 'report',
          state: queueState === 'done' ? 'completed' : workerState === 'done' ? 'ready' : 'available',
          label: `${cleanText(redactor, backlog?.title, id)} report`,
        });
      }
      const prUrl = safeUrl(runtime?.pr.url);
      if (prUrl) {
        artifacts.push({
          artifactId: `pr-${homeId}-${id}`,
          kind: 'pr',
          state: queueState === 'done' ? 'completed' : 'available',
          label: 'Pull request',
          url: prUrl,
        });
      }
      const consistency: string[] = [];
      if (runtime && backlog?.state !== 'in_flight') consistency.push('meta_without_in_flight');
      if (!runtime && backlog?.state === 'in_flight') consistency.push('in_flight_without_meta');
      if (runtime && backlog?.state === 'done') consistency.push('done_backlog_with_live_runtime');
      if (!runtime && !backlog && report) consistency.push('report_without_known_task');
      if (runtime?.backend === 'cmux' && runtime.endpoint.exists !== true) consistency.push('endpoint_unobservable');
      if (duplicateBacklog.has(id)) consistency.push('duplicate_backlog_record');

      const semantic = {
        id,
        title: backlog?.title ?? id,
        project: runtime?.project ?? backlog?.repo ?? '',
        kind: runtime?.kind ?? backlog?.kind ?? 'unknown',
        queue: { state: queueState, reason: backlog?.blocked_reason ?? backlog?.hold_reason ?? null },
        worker: {
          state: workerState,
          source: workerSource,
          detail: runtime?.current_state.detail ?? null,
        },
        endpoint: runtime
          ? {
              backend: runtime.backend,
              target: runtime.endpoint.target,
              exists: runtime.endpoint.exists,
              agentAlive: runtime.endpoint.agent_alive,
            }
          : null,
        concerns,
        report: Boolean(reportPath),
        reportPath,
        prUrl,
        consistency,
      };
      const revision = hash(stable(semantic)).slice(0, 24);
      const timeline: TaskView['timeline'] = [];
      if (runtime) {
        const eventType =
          workerState === 'failed'
            ? 'failed'
            : workerState === 'done'
              ? 'completed'
              : workerState === 'paused'
                ? 'external-wait'
                : 'progress-observed';
        timeline.push({
          eventId: `${taskUid}:${eventType}:${revision}`,
          type: eventType,
          summary: cleanText(redactor, runtime.current_state.detail, `Worker state: ${workerState}`),
          observedAt,
          confidence: 'reconciled',
        });
      }
      for (const concern of concerns) {
        timeline.push({
          eventId: `${taskUid}:decision:${concern.key}:${revision}`,
          type: 'decision-required',
          summary: concern.summary,
          observedAt,
          confidence: 'reconciled',
        });
      }
      if (reportPath) {
        timeline.push({
          eventId: `${taskUid}:report:${revision}`,
          type: 'report-ready',
          summary: 'A local report is available.',
          observedAt,
          confidence: 'authoritative',
        });
      }

      const rawKind = runtime?.kind ?? backlog?.kind;
      const kind: TaskView['kind'] = ['ship', 'scout', 'secondmate', 'captain'].includes(rawKind ?? '')
        ? (rawKind as TaskView['kind'])
        : 'unknown';
      const task: TaskView = {
        taskUid,
        title: cleanText(redactor, backlog?.title, id),
        project: cleanText(redactor, path.basename(runtime?.project || backlog?.repo || 'Firstmate'), 'Firstmate'),
        kind,
        queue: backlog?.blocked_reason || backlog?.hold_reason
          ? { state: queueState, reason: cleanText(redactor, backlog.blocked_reason ?? backlog.hold_reason, 'Waiting') }
          : { state: queueState },
        worker: runtime?.current_state.detail
          ? {
              state: workerState,
              source: workerSource,
              detail: cleanText(redactor, runtime.current_state.detail, 'State reported by Firstmate'),
              observedAt,
            }
          : { state: workerState, source: workerSource, observedAt },
        endpoint: runtime
          ? {
              backend: runtime.backend || 'unknown',
              targetRecorded: Boolean(runtime.endpoint.target),
              exists: runtime.endpoint.exists,
              agentAlive: runtime.endpoint.agent_alive,
              observedAt: runtime.endpoint.observed_at,
            }
          : {
              backend: 'unknown',
              targetRecorded: false,
              exists: null,
              agentAlive: 'not_checked',
              observedAt,
            },
        openConcerns: concerns,
        artifacts,
        timeline,
        diagnostics: {
          taskId: id,
          snapshotRevision: revision,
          stateSource: workerSource,
          stateObservedAt: observedAt,
          ...(runtime?.harness ? { workerRuntime: cleanText(redactor, runtime.harness, 'unknown') } : {}),
          ...(runtime?.backend ? { sessionProvider: cleanText(redactor, runtime.backend, 'unknown') } : {}),
        },
        consistency,
        revision,
      };
      tasks.push(task);
      associations[taskUid] = {
        taskUid,
        taskId: id,
        backend: runtime?.backend || 'unknown',
        target: runtime?.endpoint.target ?? null,
        expectedTitle: `fm-${homeTag}-${id}`,
        reportPath,
      };
    }

    const fleet = fleetViewSchema.parse({ sourceGeneratedAt: raw.generated, tasks });
    const semanticRevision = hash(stable(tasks.map((task) => ({ taskUid: task.taskUid, revision: task.revision }))));
    return fleetCacheSchema.parse({
      schema: 'qd.fleet-cache.v1',
      homeHash: hash(this.installation.home),
      codeRootHash: hash(this.installation.codeRoot),
      semanticRevision,
      fleet,
      associations,
    });
  }
}
