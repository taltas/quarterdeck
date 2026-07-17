import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

const fleetTaskSchema = z
  .object({
    task_id: z.string().regex(/^[a-z0-9][a-z0-9._-]*$/u),
    title: z.string().min(1),
    current_state: z.enum(['working', 'parked', 'blocked', 'paused', 'done', 'failed', 'unknown']),
    endpoint: z.object({ exists: z.boolean(), detail: z.string().optional() }).passthrough(),
    report: z.object({ state: z.enum(['missing', 'partial', 'available']), path: z.string().optional() }).passthrough(),
    open_decisions: z.array(z.object({ key: z.string(), summary: z.string() }).passthrough()),
  })
  .passthrough();

export const fleetSnapshotFixtureSchema = z
  .object({
    schema: z.literal('fm-fleet-snapshot.v1'),
    fm_home: z.string().min(1),
    generated: z.string().datetime({ offset: true }),
    tasks: z.array(fleetTaskSchema),
  })
  .passthrough();

export type FleetSnapshotFixture = z.infer<typeof fleetSnapshotFixtureSchema>;
export type FleetTaskFixture = z.infer<typeof fleetTaskSchema>;

export type SnapshotFailure = 'timeout' | 'exit' | 'permission' | 'watcher-error';
export type SnapshotCompletion =
  | { ok: true; stdout: string }
  | { ok: false; reason: SnapshotFailure; safeMessage: string };

export type SnapshotRequest = { requestId: number; home: string; homeEpoch: number; generation: number };

export type FleetHealth =
  | { state: 'empty' }
  | { state: 'fresh' }
  | { state: 'stale'; reason: 'timeout' | 'exit' | 'permission' | 'watcher-error' | 'oversize' | 'parse' | 'schema' | 'home-mismatch' };

export class FleetRefreshCoordinator {
  readonly requests: SnapshotRequest[] = [];
  readonly appliedRevisions: string[] = [];
  lastGood: FleetSnapshotFixture | undefined;
  health: FleetHealth = { state: 'empty' };

  private home = '';
  private homeEpoch = 0;
  private generation = 0;
  private requestCounter = 0;
  private inFlight: SnapshotRequest | undefined;
  private dirty = false;

  constructor(private readonly maximumBytes = 256_000) {}

  switchHome(home: string): SnapshotRequest {
    this.home = path.resolve(home);
    this.homeEpoch += 1;
    this.generation = 0;
    this.inFlight = undefined;
    this.dirty = false;
    this.lastGood = undefined;
    this.health = { state: 'empty' };
    return this.issue();
  }

  requestRefresh(): SnapshotRequest {
    if (this.inFlight) {
      this.dirty = true;
      return this.inFlight;
    }
    return this.issue();
  }

  watchDirty(_relativePath: string): void {
    if (this.inFlight) this.dirty = true;
    else this.issue();
  }

  watchError(): void {
    this.health = this.lastGood ? { state: 'stale', reason: 'watcher-error' } : this.health;
    this.watchDirty('state');
  }

  complete(request: SnapshotRequest, completion: SnapshotCompletion): SnapshotRequest | undefined {
    if (
      request.homeEpoch !== this.homeEpoch ||
      request.home !== this.home ||
      request.requestId !== this.inFlight?.requestId
    ) {
      return undefined;
    }
    this.inFlight = undefined;

    if (!completion.ok) {
      this.health = { state: 'stale', reason: completion.reason };
    } else if (Buffer.byteLength(completion.stdout) > this.maximumBytes) {
      this.health = { state: 'stale', reason: 'oversize' };
    } else {
      try {
        const decoded = JSON.parse(completion.stdout) as unknown;
        const parsed = fleetSnapshotFixtureSchema.safeParse(decoded);
        if (!parsed.success) this.health = { state: 'stale', reason: 'schema' };
        else if (path.resolve(parsed.data.fm_home) !== this.home) this.health = { state: 'stale', reason: 'home-mismatch' };
        else {
          const semanticRevision = JSON.stringify(
            parsed.data.tasks.map((task) => ({
              task_id: task.task_id,
              title: task.title,
              current_state: task.current_state,
              endpoint: task.endpoint,
              report: task.report,
              open_decisions: task.open_decisions,
            })),
          );
          if (this.appliedRevisions.at(-1) !== semanticRevision) this.appliedRevisions.push(semanticRevision);
          this.lastGood = parsed.data;
          this.health = { state: 'fresh' };
        }
      } catch {
        this.health = { state: 'stale', reason: 'parse' };
      }
    }

    if (!this.dirty) return undefined;
    this.dirty = false;
    return this.issue();
  }

  normalizedTasks(): Array<FleetTaskFixture & { taskUid: string }> {
    return (this.lastGood?.tasks ?? []).map((task) => ({
      ...structuredClone(task),
      taskUid: `${this.home}:${task.task_id}`,
    }));
  }

  private issue(): SnapshotRequest {
    const request = {
      requestId: ++this.requestCounter,
      home: this.home,
      homeEpoch: this.homeEpoch,
      generation: ++this.generation,
    };
    this.requests.push(request);
    this.inFlight = request;
    return request;
  }
}

export class FakeFleetFiles {
  constructor(private readonly home: string) {}

  async writeMetadataSegments(taskId: string, segments: string[]): Promise<string[]> {
    const state = path.join(this.home, 'state');
    await mkdir(state, { recursive: true, mode: 0o700 });
    const target = path.join(state, `${this.safeTaskId(taskId)}.meta`);
    const observations: string[] = [];
    let value = '';
    for (const segment of segments) {
      value += segment;
      await writeFile(target, value, { encoding: 'utf8', mode: 0o600 });
      observations.push(await readFile(target, 'utf8'));
    }
    return observations;
  }

  async atomicMetadataReplacement(taskId: string, value: string): Promise<string> {
    const state = path.join(this.home, 'state');
    await mkdir(state, { recursive: true, mode: 0o700 });
    const safeTaskId = this.safeTaskId(taskId);
    const target = path.join(state, `${safeTaskId}.meta`);
    const temporary = path.join(state, `.${safeTaskId}.meta.fixture-tmp`);
    await writeFile(temporary, value, { encoding: 'utf8', mode: 0o600 });
    await rename(temporary, target);
    return readFile(target, 'utf8');
  }

  async writeReportSegments(taskId: string, segments: string[]): Promise<Array<{ complete: boolean; text: string }>> {
    const data = path.join(this.home, 'data', this.safeTaskId(taskId));
    await mkdir(data, { recursive: true, mode: 0o700 });
    const report = path.join(data, 'report.md');
    const observations: Array<{ complete: boolean; text: string }> = [];
    let value = '';
    for (const [index, segment] of segments.entries()) {
      value += segment;
      await writeFile(report, value, { encoding: 'utf8', mode: 0o600 });
      observations.push({ complete: index === segments.length - 1, text: await readFile(report, 'utf8') });
    }
    return observations;
  }

  private safeTaskId(taskId: string): string {
    if (!/^[a-z0-9][a-z0-9._-]*$/u.test(taskId)) throw new Error('Unsafe fixture task ID');
    return taskId;
  }
}

export function fleetSnapshot(home: string, tasks: FleetTaskFixture[], generated = '2026-07-16T12:00:00.000Z'): FleetSnapshotFixture {
  return {
    schema: 'fm-fleet-snapshot.v1',
    fm_home: path.resolve(home),
    generated,
    tasks: structuredClone(tasks),
  };
}

export function fleetTask(taskId: string, state: FleetTaskFixture['current_state'] = 'working'): FleetTaskFixture {
  return {
    task_id: taskId,
    title: `Fixture task ${taskId}`,
    current_state: state,
    endpoint: { exists: true },
    report: { state: 'missing' },
    open_decisions: [],
  };
}
