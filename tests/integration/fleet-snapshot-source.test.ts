import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AtomicJsonStore } from '../../src/main/persistence/atomic-store';
import { ArtifactRepository } from '../../src/main/integration/artifact-repository';
import type { CommandRequest, CommandResult, CommandRunner } from '../../src/main/integration/command';
import { FirstmateFleetSnapshotSource } from '../../src/main/integration/fleet-snapshot-source';
import { validateFirstmateInstallation } from '../../src/main/integration/installation';
import { Redactor } from '../../src/main/integration/redaction';
import { productionSettingsSchema } from '../../src/main/integration/settings';

const roots: string[] = [];
const FIXED_TIME = '2026-07-16T12:00:00.000Z';

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'quarterdeck-fleet-'));
  roots.push(root);
  const codeRoot = path.join(root, 'firstmate-code');
  const home = path.join(root, 'firstmate-home');
  const appData = path.join(root, 'app-data');
  await mkdir(path.join(codeRoot, 'bin'), { recursive: true });
  for (const child of ['state', 'data', 'config', 'projects']) await mkdir(path.join(home, child), { recursive: true });
  const executable = path.join(codeRoot, 'bin', 'fm-fleet-snapshot.sh');
  await writeFile(
    executable,
    '#!/bin/sh\n[ "$1" = "--json" ] || exit 91\n[ -z "$OPENAI_API_KEY" ] || exit 92\nexec /bin/cat "$FM_HOME/snapshot.json"\n',
    { mode: 0o700 },
  );
  await chmod(executable, 0o700);
  const settings = productionSettingsSchema.parse({
    schema: 'qd.production-settings.v1',
    firstmateCodeRoot: codeRoot,
    firstmateHome: home,
    projectsDirectory: path.join(home, 'projects'),
    preferredHarness: 'opencode',
    executablePath: '/usr/bin/false',
    defaultModel: null,
    defaultProfile: null,
    runtimeBackend: 'firstmate',
    cmux: { integration: 'disabled', executablePath: null, useAmbientPassword: false },
    notifications: {
      enabled: true,
      captainInput: true,
      taskCompletion: true,
      taskFailure: true,
      longTurnCompletion: true,
      hideDetail: false,
    },
    completedTaskVisibility: 'recent',
    logLevel: 'info',
    theme: 'system',
    textSize: 'default',
  });
  const installation = await validateFirstmateInstallation(settings);
  return { root, codeRoot, home, appData, installation };
}

function rawTask(input: {
  id: string;
  title: string;
  project: string;
  state: 'working' | 'parked' | 'done' | 'failed';
  source?: 'run-step' | 'pane' | 'status-log' | 'none';
  detail: string;
  reportPath?: string;
  decision?: { key: string; verb: 'needs-decision' | 'blocked'; summary: string };
  endpoint?: string;
}) {
  const backlog = {
    order: 1,
    state: 'in_flight',
    structured: true,
    id: input.id,
    title: input.title,
    repo: input.project,
    kind: 'scout',
    hold_reason: null,
    blocked_reason: null,
    raw: `- [ ] ${input.id}`,
  };
  return {
    id: input.id,
    kind: 'scout',
    harness: 'opencode',
    mode: 'local-only',
    yolo: 'off',
    project: input.project,
    backend: input.endpoint ? 'cmux' : 'tmux',
    paths: {
      meta: { path: `/private/state/${input.id}.meta`, present: true },
      status_log: { path: `/private/state/${input.id}.status`, present: true },
      worktree: { path: `/private/projects/${input.id}`, present: true },
      home: { path: null, present: false },
      report: { path: input.reportPath ?? `/private/data/${input.id}/report.md`, present: Boolean(input.reportPath) },
    },
    current_state: {
      state: input.state,
      source: input.source ?? 'status-log',
      detail: input.detail,
      observed_at: FIXED_TIME,
    },
    endpoint: {
      target: input.endpoint ?? 'fixture:1',
      exists: input.endpoint ? true : null,
      agent_alive: 'not_checked',
      observed_at: FIXED_TIME,
    },
    pr: { url: null, source: 'absent' },
    hints: {
      open_decisions: input.decision ? [input.decision] : [],
      scout_report_present: Boolean(input.reportPath),
    },
    backlog,
  };
}

function snapshot(input: {
  codeRoot: string;
  home: string;
  generated?: string;
  token?: string;
  reportPath: string;
}) {
  const first = rawTask({
    id: 'task-a',
    title: `Review API behavior ${input.token ?? ''}`.trim(),
    project: '/private/repos/atlas',
    state: 'parked',
    detail: 'Waiting for the captain',
    decision: { key: 'api-shape', verb: 'needs-decision', summary: 'Choose the API shape' },
    endpoint: '11111111-1111-1111-1111-111111111111:22222222-2222-2222-2222-222222222222',
    reportPath: input.reportPath,
  });
  const second = rawTask({
    id: 'task-b',
    title: 'Trace release output',
    project: '/private/repos/beacon',
    state: 'working',
    source: 'run-step',
    detail: 'Running focused checks',
  });
  return {
    schema: 'fm-fleet-snapshot.v1',
    generated: input.generated ?? FIXED_TIME,
    fm_home: input.home,
    roots: {
      fm_root: input.codeRoot,
      state: path.join(input.home, 'state'),
      data: path.join(input.home, 'data'),
      config: path.join(input.home, 'config'),
      projects: path.join(input.home, 'projects'),
    },
    backlog: { path: path.join(input.home, 'data', 'backlog.md'), present: true, records: [first.backlog, second.backlog] },
    tasks: [first, second],
    scout_reports: [{ id: 'task-a', path: input.reportPath, kind: 'scout' }],
    secondmate_current: { records: [] },
    secondmate_landed: { records: [] },
    secondmate_guidance: { note: 'fixture' },
  };
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('FirstmateFleetSnapshotSource', () => {
  it('executes the read-only argv, normalizes two independent tasks and report links, and preserves last-known-good state', async () => {
    const world = await fixture();
    const reportPath = path.join(world.home, 'data', 'task-a', 'report.md');
    await mkdir(path.dirname(reportPath), { recursive: true });
    await writeFile(reportPath, '# Fixture report\n\n[Reference](https://example.com/report)\n', { mode: 0o600 });
    const token = 'sk-proj-FLEET_SECRET_CANARY_123456';
    await writeFile(
      path.join(world.home, 'snapshot.json'),
      JSON.stringify(snapshot({ codeRoot: world.codeRoot, home: world.home, reportPath, token })),
    );
    const redactor = new Redactor({ knownSecrets: [token], privatePaths: [world.home, world.codeRoot] });
    const source = new FirstmateFleetSnapshotSource(world.installation, new AtomicJsonStore(world.appData), {
      environment: { PATH: process.env.PATH, HOME: world.root, OPENAI_API_KEY: token },
      refreshIntervalMs: 60_000,
      maxOutputBytes: 32_000,
      redactor,
    });
    const updates: string[] = [];
    await source.initialize();
    await source.start((fleet) => updates.push(fleet.tasks.map((task) => task.revision).join(',')));
    const fleet = source.read();
    expect(fleet?.tasks).toHaveLength(2);
    expect(fleet?.tasks.map((task) => task.diagnostics.taskId)).toEqual(['task-a', 'task-b']);
    expect(fleet?.tasks[0]).toMatchObject({
      queue: { state: 'in-flight' },
      worker: { state: 'parked', source: 'status-log' },
      endpoint: { backend: 'cmux', exists: true },
      openConcerns: [{ key: 'api-shape', verb: 'needs-decision', audience: 'captain' }],
    });
    expect(fleet?.tasks[0]?.title).not.toContain(token);
    expect(fleet?.tasks[0]?.artifacts[0]?.artifactId).toMatch(/^report-/u);
    expect(updates).toHaveLength(1);

    const artifactId = fleet!.tasks[0]!.artifacts[0]!.artifactId;
    const repository = new ArtifactRepository(world.installation, source, redactor);
    const report = await repository.read(artifactId);
    expect(report.ok && report.value.markdown).toContain('https://example.com/report');

    await writeFile(
      path.join(world.home, 'snapshot.json'),
      JSON.stringify(
        snapshot({
          codeRoot: world.codeRoot,
          home: world.home,
          reportPath,
          token,
          generated: '2026-07-16T12:01:00.000Z',
        }),
      ),
    );
    await source.refresh();
    expect(updates).toHaveLength(1);

    await writeFile(path.join(world.home, 'snapshot.json'), 'x'.repeat(40_000));
    expect((await source.refresh())?.tasks).toHaveLength(2);
    expect(source.getHealth().state).toBe('stale');

    await writeFile(path.join(world.home, 'snapshot.json'), '{invalid-json');
    const retained = await source.refresh();
    expect(retained?.tasks).toHaveLength(2);
    expect(source.getHealth().state).toBe('stale');
    source.dispose();

    const otherHome = path.join(world.root, 'other-firstmate-home');
    for (const child of ['state', 'data', 'config', 'projects']) await mkdir(path.join(otherHome, child), { recursive: true });
    const otherSource = new FirstmateFleetSnapshotSource(
      { ...world.installation, home: otherHome, projectsDirectory: path.join(otherHome, 'projects') },
      new AtomicJsonStore(world.appData),
    );
    await otherSource.initialize();
    expect(otherSource.read()).toBeUndefined();
    otherSource.dispose();
  });

  it('keeps one process in flight and collapses concurrent hints into one trailing refresh', async () => {
    const world = await fixture();
    const reportPath = path.join(world.home, 'data', 'task-a', 'report.md');
    await mkdir(path.dirname(reportPath), { recursive: true });
    await writeFile(reportPath, '# Report\n');
    const output = JSON.stringify(snapshot({ codeRoot: world.codeRoot, home: world.home, reportPath }));
    const releases: Array<() => void> = [];
    let calls = 0;
    let active = 0;
    let maximumActive = 0;
    const runner: CommandRunner = {
      run(_request: CommandRequest): Promise<CommandResult> {
        calls += 1;
        active += 1;
        maximumActive = Math.max(maximumActive, active);
        return new Promise((resolve) => {
          releases.push(() => {
            active -= 1;
            resolve({ stdout: output, stderr: '', exitCode: 0 });
          });
        });
      },
    };
    const source = new FirstmateFleetSnapshotSource(world.installation, new AtomicJsonStore(world.appData), { runner });
    await source.initialize();
    const first = source.refresh();
    const second = source.refresh();
    expect(calls).toBe(1);
    releases.shift()?.();
    await vi.waitFor(() => expect(calls).toBe(2));
    releases.shift()?.();
    await Promise.all([first, second]);
    expect(maximumActive).toBe(1);
    expect(calls).toBe(2);
    source.dispose();
  });

  it('retains the accepted snapshot when the bounded command times out', async () => {
    const world = await fixture();
    const reportPath = path.join(world.home, 'data', 'task-a', 'report.md');
    await mkdir(path.dirname(reportPath), { recursive: true });
    await writeFile(reportPath, '# Report\n');
    const output = JSON.stringify(snapshot({ codeRoot: world.codeRoot, home: world.home, reportPath }));
    let calls = 0;
    const runner: CommandRunner = {
      async run(): Promise<CommandResult> {
        calls += 1;
        if (calls === 1) return { stdout: output, stderr: '', exitCode: 0 };
        throw Object.assign(new Error('fixture timeout'), { code: 'timed-out' });
      },
    };
    const source = new FirstmateFleetSnapshotSource(world.installation, new AtomicJsonStore(world.appData), { runner });
    await source.initialize();
    expect((await source.refresh())?.tasks).toHaveLength(2);
    expect((await source.refresh())?.tasks).toHaveLength(2);
    expect(source.getHealth()).toMatchObject({ state: 'stale', message: 'The fleet snapshot timed out.' });
    source.dispose();
  });
});
