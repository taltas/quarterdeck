import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { acceptanceCanaries } from '../fixtures/acceptance-world';
import {
  prepareScreenshotFixture,
  screenshotFixtures,
  screenshotIntegrationGap,
} from '../fixtures/screenshot-scenarios';

describe('deterministic screenshot entry points', () => {
  it('defines every required fixture with a stable barrier, theme, and viewport', () => {
    expect(screenshotFixtures.map((fixture) => fixture.id)).toEqual([
      'idle',
      'one-worker',
      'two-workers',
      'needs-attention',
      'failure',
      'report',
      'disconnected',
      'invalid-install',
      'light',
      'dark',
      'narrow',
      'long-content',
    ]);
    expect(new Set(screenshotFixtures.map((fixture) => fixture.barrier)).size).toBe(screenshotFixtures.length);
    expect(screenshotFixtures.every((fixture) => fixture.viewport.width >= 760 && fixture.viewport.height >= 600)).toBe(true);
    expect(screenshotFixtures.find((fixture) => fixture.id === 'report')?.actions).toEqual([
      'open-task:demo-home:auth-review',
      'open-report:report-auth-review',
    ]);
  });

  it('prepares schema-valid snapshots deterministically without launching Electron', () => {
    for (const fixture of screenshotFixtures) {
      const first = prepareScreenshotFixture(fixture);
      const second = prepareScreenshotFixture(fixture);
      expect(second).toEqual(first);
      expect(first.settings.theme).toBe(fixture.theme);
      expect(first.revision).toBe(`screenshot-${fixture.id}-r1`);
    }

    const invalid = prepareScreenshotFixture(screenshotFixtures.find((fixture) => fixture.id === 'invalid-install')!);
    expect(invalid.connection).toMatchObject({ state: 'error' });
    const long = prepareScreenshotFixture(screenshotFixtures.find((fixture) => fixture.id === 'long-content')!);
    expect(long.conversation.messages.at(-1)?.text.length).toBeGreaterThan(500);
    expect(long.fleet.tasks[0]?.title.length).toBeGreaterThan(500);
  });

  it('keeps all screenshot fixture data free of security canaries', () => {
    const serialized = JSON.stringify(screenshotFixtures.map(prepareScreenshotFixture));
    for (const canary of Object.values(acceptanceCanaries)) expect(serialized).not.toContain(canary);
  });

  it('guards the existing capture command to BrowserWindow-only isolated demo state', async () => {
    const script = await readFile(path.join(process.cwd(), 'scripts/capture-screenshots.mjs'), 'utf8');
    const matrix = JSON.parse(await readFile(path.join(process.cwd(), 'scripts/screenshot-matrix.json'), 'utf8')) as Array<{
      id: string;
      scenario: string;
      theme: string;
      width: number;
      height: number;
    }>;
    const main = await readFile(path.join(process.cwd(), 'src/main/index.ts'), 'utf8');
    expect(main).toContain('window.webContents.capturePage({');
    expect(main).toContain('document.getAnimations().forEach((animation) => animation.finish())');
    expect(main).toContain("app.commandLine.appendSwitch('lang', 'en-US')");
    expect(main).toContain("if (!demo) throw new Error('--capture-screenshot requires an explicit --demo flag.')");
    expect(main).toContain('useContentSize: Boolean(screenshot)');
    expect(main).toContain("capturedImage.resize({ width: options.width, height: options.height, quality: 'best' })");
    expect(main).toContain("app.commandLine.appendSwitch('force-device-scale-factor', '1')");
    expect(main).toContain('const gotLock = options.screenshot || app.requestSingleInstanceLock()');
    expect(main).toContain("app.on('before-quit'");
    expect(main).toContain('if (shutdownReadyToExit) return');
    expect(main).toContain('const senderId = window.webContents.id');
    expect(main).not.toContain('const senderId = mainWindow?.webContents.id');
    expect(main).toContain('void shutdownApplication(0)');
    expect(main).toContain('void shutdownApplication(1)');
    expect(main).toContain('mainWindow?.destroy()');
    expect(main).toContain("await rm(demoRoot, { recursive: true, force: true })");
    expect(script).toContain('--capture-screenshot=');
    expect(script).toContain('--demo');
    expect(script).toContain('--quarterdeck-data-dir=');
    expect(script).toContain('--user-data-dir=');
    expect(script).toContain('--screenshot-width=');
    expect(script).toContain('--screenshot-height=');
    expect(script).toContain('defaultTimeoutMs');
    expect(script).toContain('replaceReleaseSet');
    expect(matrix.map((item) => item.id)).toEqual([
      'idle-conversation',
      'two-workers-dark',
      'captain-input',
      'task-failure',
      'report-available',
      'dark-theme',
      'narrow-responsive',
    ]);
    expect(matrix.some((item) => item.theme === 'dark')).toBe(true);
    expect(matrix.some((item) => item.width === 760)).toBe(true);
    expect(script).not.toContain('screencapture');
    expect(script).not.toMatch(/\bcmux\b/u);
    expect(screenshotIntegrationGap).toContain('principal release matrix');
  });

  it('has narrow breakpoints and explicit long-content containment rules', async () => {
    const styles = await readFile(path.join(process.cwd(), 'src/renderer/styles.css'), 'utf8');
    expect(styles).toContain('@media (max-width: 900px)');
    expect(styles).toContain('@media (max-width: 620px)');
    expect(styles.match(/overflow-wrap: anywhere/g)?.length).toBeGreaterThanOrEqual(4);
    expect(styles.match(/min-width: 0/g)?.length).toBeGreaterThanOrEqual(10);
  });
});
