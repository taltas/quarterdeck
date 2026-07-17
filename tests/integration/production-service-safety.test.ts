import { access, chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProductionQuarterdeckService } from '../../src/main/integration/production-quarterdeck-service';
import { AtomicJsonStore } from '../../src/main/persistence/atomic-store';

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('ProductionQuarterdeckService safety gates', () => {
  it('awaits asynchronous primary adapter disposal', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'quarterdeck-production-safety-'));
    roots.push(root);
    let releasePrimary: () => void = () => undefined;
    const primaryDispose = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          releasePrimary = resolve;
        }),
    );
    const service = new ProductionQuarterdeckService(
      new AtomicJsonStore(path.join(root, 'app-data')),
      { show: () => undefined },
    );
    Object.assign(service, { primary: { dispose: primaryDispose } });

    let disposed = false;
    const disposing = service.dispose().then(() => {
      disposed = true;
    });
    await vi.waitFor(() => expect(primaryDispose).toHaveBeenCalledOnce());
    expect(disposed).toBe(false);

    releasePrimary();
    await disposing;
    expect(disposed).toBe(true);
  });

  it('does not start a replacement when explicit reconnect finds no recorded primary', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'quarterdeck-production-safety-'));
    roots.push(root);
    const reconnect = vi.fn(async () => ({ state: 'not-found' as const }));
    const start = vi.fn();
    const service = new ProductionQuarterdeckService(
      new AtomicJsonStore(path.join(root, 'app-data')),
      { show: () => undefined },
    );
    Object.assign(service, {
      installation: { home: path.join(root, 'firstmate-home') },
      primary: { reconnect, start },
      fleetSource: { refresh: vi.fn() },
    });

    await expect(service.retryConnection()).resolves.toMatchObject({
      ok: false,
      error: { code: 'disconnected', retryable: true },
    });
    expect(reconnect).toHaveBeenCalledOnce();
    expect(start).not.toHaveBeenCalled();
  });

  it('keeps the app usable and launches nothing when installation validation fails', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'quarterdeck-production-safety-'));
    roots.push(root);
    const home = path.join(root, 'firstmate-home');
    for (const child of ['state', 'data', 'config', 'projects']) await mkdir(path.join(home, child), { recursive: true });
    const sentinel = path.join(root, 'harness-launched');
    const executable = path.join(root, 'fake-opencode');
    await writeFile(executable, `#!/bin/sh\n/usr/bin/touch '${sentinel}'\nexit 99\n`, { mode: 0o700 });
    await chmod(executable, 0o700);
    const service = new ProductionQuarterdeckService(
      new AtomicJsonStore(path.join(root, 'app-data')),
      { show: () => undefined },
      {
        environment: { PATH: '', HOME: path.join(root, 'isolated-user-home') },
        settingsOverrides: {
          firstmateCodeRoot: path.join(root, 'missing-code-root'),
          firstmateHome: home,
          projectsDirectory: path.join(home, 'projects'),
          executablePath: executable,
          preferredHarness: 'opencode',
        },
      },
    );
    await service.initialize();
    const snapshot = service.getSnapshot();
    expect(snapshot.ok && snapshot.value.connection.state).toBe('error');
    await expect(access(sentinel)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(
      service.sendCaptainMessage({ commandId: 'must-not-launch', text: 'This must stay local and rejected.' }),
    ).resolves.toMatchObject({ status: 'rejected' });
    await service.dispose();
  });
});
