import { beforeAll, describe, expect, it, vi } from 'vitest';

const electron = vi.hoisted(() => ({
  app: {
    commandLine: { appendSwitch: vi.fn() },
    disableHardwareAcceleration: vi.fn(),
    exit: vi.fn(),
    on: vi.fn(),
    requestSingleInstanceLock: vi.fn(() => false),
  },
}));

vi.mock('electron', () => ({
  app: electron.app,
  BrowserWindow: class {},
  ipcMain: { handle: vi.fn() },
  nativeTheme: {},
  Notification: class {},
  safeStorage: {},
  shell: { openExternal: vi.fn() },
}));

let parseStartupOptions: typeof import('../../src/main/index').parseStartupOptions;

beforeAll(async () => {
  ({ parseStartupOptions } = await import('../../src/main/index'));
});

const validCaptureArguments = [
  'electron',
  'quarterdeck',
  '--demo',
  '--scenario=two-workers',
  '--screenshot-theme=dark',
  '--screenshot-width=1280',
  '--screenshot-height=900',
  '--capture-screenshot=/private/tmp/quarterdeck.png',
];

describe('screenshot startup argument safety', () => {
  it('accepts a complete explicit demo capture request', () => {
    expect(parseStartupOptions(validCaptureArguments)).toEqual({
      demo: true,
      scenario: 'two-workers',
      screenshot: {
        output: '/private/tmp/quarterdeck.png',
        theme: 'dark',
        width: 1280,
        height: 900,
      },
    });
  });

  it('rejects screenshot capture unless demo mode is explicit', () => {
    expect(() => parseStartupOptions(validCaptureArguments.filter((argument) => argument !== '--demo'))).toThrow(
      '--capture-screenshot requires an explicit --demo flag.',
    );
  });

  it.each([
    ['valued demo flag', ['--demo=true'], 'Invalid --demo flag.'],
    ['bare output', ['--demo', '--capture-screenshot'], 'Invalid --capture-screenshot value.'],
    ['empty data root', ['--demo', '--quarterdeck-data-dir='], 'Invalid --quarterdeck-data-dir value.'],
    ['duplicate output', [...validCaptureArguments.slice(2), '--capture-screenshot=/tmp/second.png'], 'Invalid --capture-screenshot value.'],
    [
      'unknown scenario',
      validCaptureArguments.slice(2).map((argument) =>
        argument === '--scenario=two-workers' ? '--scenario=not-a-scenario' : argument,
      ),
      'Unknown Quarterdeck demo scenario',
    ],
    [
      'invalid theme',
      validCaptureArguments.slice(2).map((argument) =>
        argument === '--screenshot-theme=dark' ? '--screenshot-theme=system' : argument,
      ),
      'Invalid --screenshot-theme value.',
    ],
    [
      'undersized width',
      validCaptureArguments.slice(2).map((argument) =>
        argument === '--screenshot-width=1280' ? '--screenshot-width=759' : argument,
      ),
      'Invalid --screenshot-width value.',
    ],
    [
      'capture configuration without output',
      ['--demo', '--screenshot-theme=light', '--screenshot-width=1280', '--screenshot-height=900'],
      'Screenshot options require --capture-screenshot.',
    ],
  ])('rejects malformed %s arguments before startup', (_name, args, message) => {
    expect(() => parseStartupOptions(['electron', 'quarterdeck', ...args])).toThrow(message);
  });
});
