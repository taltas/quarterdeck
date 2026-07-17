import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { scenarioSnapshot } from '../../src/fixtures/scenarios';
import { ManualClock } from '../../src/main/fake/clock';
import { FakeQuarterdeckService } from '../../src/main/fake/fake-quarterdeck-service';
import { AtomicJsonStore } from '../../src/main/persistence/atomic-store';
import {
  AcceptanceWorld,
  acceptanceCanaries,
  lifecycleCommands,
} from '../fixtures/acceptance-world';
import { FakeInstallationRegistry } from '../fixtures/fake-primary-session';

const worlds: AcceptanceWorld[] = [];

async function world(): Promise<AcceptanceWorld> {
  const created = await AcceptanceWorld.create();
  worlds.push(created);
  return created;
}

afterEach(async () => {
  await Promise.all(worlds.splice(0).map((item) => item.cleanup()));
});

async function sourceText(directory: string): Promise<string> {
  const entries = await readdir(directory, { withFileTypes: true });
  const contents: string[] = [];
  for (const entry of entries) {
    const candidate = path.join(directory, entry.name);
    if (entry.isDirectory()) contents.push(await sourceText(candidate));
    else if (/\.[cm]?[jt]sx?$/u.test(entry.name)) contents.push(await readFile(candidate, 'utf8'));
  }
  return contents.join('\n');
}

describe('isolated application boundaries', () => {
  it('starts against an explicit valid fake installation and returns a typed not-found error', async () => {
    const fixture = await world();
    const installations = new FakeInstallationRegistry();
    const codeRoot = path.join(fixture.root, 'firstmate-code');
    installations.add(codeRoot, fixture.home);

    expect(installations.probe(codeRoot, fixture.home)).toEqual({
      ok: true,
      root: codeRoot,
      home: fixture.home,
      snapshotExecutable: path.join(codeRoot, 'bin', 'fm-fleet-snapshot.sh'),
    });
    expect(installations.probe(path.join(fixture.root, 'missing'), fixture.home)).toEqual({
      ok: false,
      error: {
        code: 'firstmate-install-not-found',
        message: 'Firstmate was not found at the configured location. Choose a valid Firstmate installation.',
        retryable: false,
      },
    });
    expect(scenarioSnapshot('invalid-install').connection).toMatchObject({
      state: 'error',
      error: { message: expect.stringContaining('No valid Firstmate installation') },
    });
  });

  it('creates mode-0700 worlds, private files, explicit homes, and shadows every executable', async () => {
    const fixture = await world();
    await fixture.writePrivate('firstmate-home/data/private-fixture.txt', 'private fixture');
    const environment = fixture.explicitChildEnvironment();
    const modes = await fixture.assertPrivateModes();

    expect(modes.root).toBe(0o700);
    expect(modes.files).toContain(0o600);
    expect(modes.executables).toHaveLength(18);
    expect(new Set(modes.executables)).toEqual(new Set([0o700]));
    expect(environment.FM_HOME).toBe(fixture.home);
    expect(environment.PATH).toBe(fixture.fakebin);
    expect(environment).not.toHaveProperty('GH_TOKEN');
    expect(environment).not.toHaveProperty('OPENAI_API_KEY');
    expect(environment).not.toHaveProperty('CMUX_SOCKET_PASSWORD');
    expect(() => fixture.explicitChildEnvironment('/Users/example/live-firstmate')).toThrow(/escaped/);
  });

  it('runs demo persistence without touching a Firstmate home or lifecycle surface', async () => {
    const fixture = await world();
    const wake = await fixture.writePrivate('firstmate-home/state/.wake-queue', 'do-not-drain\n');
    const service = new FakeQuarterdeckService(
      new AtomicJsonStore(path.join(fixture.appData, 'fake-service')),
      new ManualClock(),
      'one-worker',
    );
    await service.initialize();
    await service.sendCaptainMessage({ commandId: 'terminal-safety', text: 'Do not touch terminal Firstmate.' });
    await service.flushPersistence();

    expect(await readFile(wake, 'utf8')).toBe('do-not-drain\n');
    const adapterSource = await readFile(path.join(process.cwd(), 'src/shared/adapters.ts'), 'utf8');
    for (const command of lifecycleCommands) expect(adapterSource).not.toContain(`${command}(`);
    service.dispose();
  });

  it('keeps production code structurally disconnected from process, socket, and Firstmate lifecycle APIs', async () => {
    const renderer = await sourceText(path.join(process.cwd(), 'src', 'renderer'));
    const preload = await sourceText(path.join(process.cwd(), 'src', 'preload'));
    const source = await sourceText(path.join(process.cwd(), 'src'));
    expect(renderer).not.toMatch(/node:(?:child_process|net|dgram)|from ['"](?:child_process|net|dgram)['"]/u);
    expect(preload).not.toMatch(/node:(?:child_process|net|dgram)|from ['"](?:child_process|net|dgram)['"]/u);
    expect(source).not.toMatch(/fm-(?:session-start|spawn|recover|teardown|wake|send)\.sh/u);
    expect(source).not.toContain('/Users/taltas/Documents/projects/firstmate');

    const command = await readFile(path.join(process.cwd(), 'src/main/integration/command.ts'), 'utf8');
    expect(command).toContain('spawn(request.executable, request.args');
    expect(command).toContain('shell: false');
    expect(command).not.toMatch(/\bexec(?:File|Sync)?\s*\(|shell:\s*true/u);
  });

  it('recursively excludes distinct canaries from diagnostics, logs, ledgers, and screenshot fixtures', async () => {
    const fixture = await world();
    await fixture.writePrivate('firstmate-home/data/captain.md', acceptanceCanaries.captain);
    await fixture.writePrivate('firstmate-home/data/task/report.md', acceptanceCanaries.report);
    await fixture.writePrivate('firstmate-home/state/task.status', acceptanceCanaries.cliStderr);

    const unsafeDiagnostic = {
      environment: acceptanceCanaries,
      authorization: acceptanceCanaries.authorization,
      nested: {
        stderr: `${acceptanceCanaries.cliStderr} ${acceptanceCanaries.urlUserinfo}`,
        reportText: acceptanceCanaries.report,
        captainText: acceptanceCanaries.captain,
      },
    };
    const sanitized = fixture.sanitize(unsafeDiagnostic);
    await fixture.writePrivate('diagnostics/renderer-errors.json', JSON.stringify(sanitized));
    await fixture.writePrivate('logs/main.log', JSON.stringify(sanitized));
    await fixture.writePrivate('screenshots/idle.fixture.json', JSON.stringify({ scenario: 'idle', safe: true }));
    await fixture.appendSafeCommand(
      fixture.safeCommand('sendCaptainMessage', 'primary-session', acceptanceCanaries.captain, 'accepted'),
    );

    expect(await fixture.scanPublicArtifacts()).toEqual([]);
    const ledger = await readFile(fixture.commandLedger, 'utf8');
    expect(ledger).toContain(`"byteCount":${Buffer.byteLength(acceptanceCanaries.captain)}`);
    expect(ledger).not.toContain(acceptanceCanaries.captain);
    for (const canary of Object.values(acceptanceCanaries)) {
      expect(JSON.stringify(sanitized)).not.toContain(canary);
    }
  });
});
