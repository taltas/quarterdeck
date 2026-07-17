import { app, BrowserWindow, ipcMain, nativeTheme, Notification, shell, type IpcMainInvokeEvent } from 'electron';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  interruptInputSchema,
  focusTaskInputSchema,
  openExternalInputSchema,
  publicSettingsPatchSchema,
  readArtifactInputSchema,
  sendMessageInputSchema,
  subscribeInputSchema,
  unsubscribeInputSchema,
  type AppEvent,
  type BridgeResult,
  type SafeError,
} from '../shared/contracts';
import { IPC } from '../shared/ipc';
import { scenarioSnapshot, type ScenarioName } from '../fixtures/scenarios';
import { ScenarioClock } from './fake/clock';
import { FakeQuarterdeckService } from './fake/fake-quarterdeck-service';
import { AtomicJsonStore } from './persistence/atomic-store';
import type { QuarterdeckService } from './service';
import { ProductionQuarterdeckService } from './integration/production-quarterdeck-service';
import type { ProductionSettingsOverrides } from './integration/settings';
import type { NativeNotificationPayload, NativeNotificationSink } from './integration/notifications';

declare const MAIN_WINDOW_WEBPACK_ENTRY: string;
declare const MAIN_WINDOW_PRELOAD_WEBPACK_ENTRY: string;

const validScenarios = new Set<ScenarioName>([
  'idle',
  'one-worker',
  'two-workers',
  'needs-attention',
  'task-failure',
  'report-completion',
  'interruption',
  'restart-reconnect',
  'disconnected',
  'invalid-install',
  'long-content',
]);

let mainWindow: BrowserWindow | undefined;
let service: QuarterdeckService | undefined;
let transientDemoRoot: string | undefined;
let startupOptions: StartupOptions | undefined;
let shutdownPromise: Promise<void> | undefined;
let shutdownExitCode = 0;
let shutdownReadyToExit = false;
let demoRootCreationPromise: Promise<string> | undefined;
let serviceInitializationPromise: Promise<void> | undefined;
const rendererSubscriptions = new Map<string, number>();

interface ScreenshotStartupOptions {
  output: string;
  theme: 'light' | 'dark';
  width: number;
  height: number;
}

interface StartupOptions {
  demo: boolean;
  scenario: ScenarioName;
  dataRoot?: string;
  screenshot?: ScreenshotStartupOptions;
}

function argumentValue(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv.find((argument) => argument.startsWith(prefix))?.slice(prefix.length);
}

function startupArgumentValue(argv: readonly string[], name: string): string | undefined {
  const option = `--${name}`;
  const matches = argv.filter((argument) => argument === option || argument.startsWith(`${option}=`));
  if (matches.length === 0) return undefined;
  if (matches.length > 1 || matches[0] === option) throw new Error(`Invalid --${name} value.`);
  const value = matches[0]?.slice(option.length + 1);
  if (!value) throw new Error(`Invalid --${name} value.`);
  return value;
}

function startupFlag(argv: readonly string[], name: string): boolean {
  const option = `--${name}`;
  const matches = argv.filter((argument) => argument === option || argument.startsWith(`${option}=`));
  if (matches.length === 0) return false;
  if (matches.length !== 1 || matches[0] !== option) throw new Error(`Invalid --${name} flag.`);
  return true;
}

function screenshotDimension(name: 'screenshot-width' | 'screenshot-height', raw: string | undefined): number {
  if (!raw) throw new Error(`Missing --${name} value.`);
  const value = Number(raw);
  const minimum = name === 'screenshot-width' ? 760 : 600;
  if (!Number.isInteger(value) || value < minimum || value > 4096) throw new Error(`Invalid --${name} value.`);
  return value;
}

export function parseStartupOptions(argv: readonly string[]): StartupOptions {
  const demo = startupFlag(argv, 'demo');
  const scenarioValue = startupArgumentValue(argv, 'scenario');
  const dataRoot = startupArgumentValue(argv, 'quarterdeck-data-dir');
  if (scenarioValue && !validScenarios.has(scenarioValue as ScenarioName)) {
    throw new Error(`Unknown Quarterdeck demo scenario: ${scenarioValue}`);
  }
  const scenario = (scenarioValue as ScenarioName | undefined) ?? 'idle';
  const output = startupArgumentValue(argv, 'capture-screenshot');
  const themeValue = startupArgumentValue(argv, 'screenshot-theme');
  const widthValue = startupArgumentValue(argv, 'screenshot-width');
  const heightValue = startupArgumentValue(argv, 'screenshot-height');
  const hasScreenshotConfiguration = themeValue !== undefined || widthValue !== undefined || heightValue !== undefined;

  if (!output) {
    if (hasScreenshotConfiguration) throw new Error('Screenshot options require --capture-screenshot.');
    return { demo, scenario, ...(dataRoot ? { dataRoot } : {}) };
  }
  if (!demo) throw new Error('--capture-screenshot requires an explicit --demo flag.');
  if (themeValue !== 'light' && themeValue !== 'dark') throw new Error('Invalid --screenshot-theme value.');

  return {
    demo,
    scenario,
    ...(dataRoot ? { dataRoot } : {}),
    screenshot: {
      output,
      theme: themeValue,
      width: screenshotDimension('screenshot-width', widthValue),
      height: screenshotDimension('screenshot-height', heightValue),
    },
  };
}

function productionSettingsOverrides(): ProductionSettingsOverrides {
  const overrides: ProductionSettingsOverrides = {};
  const set = <K extends keyof ProductionSettingsOverrides>(key: K, name: string): void => {
    const value = argumentValue(name);
    if (value) overrides[key] = value as ProductionSettingsOverrides[K];
  };
  set('firstmateCodeRoot', 'firstmate-code-root');
  set('firstmateHome', 'firstmate-home');
  set('projectsDirectory', 'projects-directory');
  set('preferredHarness', 'preferred-harness');
  set('executablePath', 'harness-executable');
  set('defaultModel', 'default-model');
  set('defaultProfile', 'default-profile');
  set('runtimeBackend', 'runtime-backend');
  set('cmuxIntegration', 'cmux-integration');
  set('cmuxExecutablePath', 'cmux-executable');
  set('completedTaskVisibility', 'completed-task-visibility');
  set('logLevel', 'log-level');
  return overrides;
}

function safeFailure(message = 'Quarterdeck could not complete that operation.'): BridgeResult<never> {
  const error: SafeError = { code: 'internal', message, retryable: true, correlationId: crypto.randomUUID() };
  return { ok: false, error };
}

function senderIsTrusted(event: IpcMainInvokeEvent): boolean {
  if (!mainWindow || event.sender.id !== mainWindow.webContents.id) return false;
  if (event.senderFrame !== mainWindow.webContents.mainFrame) return false;
  try {
    const url = new URL(event.senderFrame.url);
    return url.protocol === 'file:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname));
  } catch {
    return false;
  }
}

function requireTrusted(event: IpcMainInvokeEvent): void {
  if (!senderIsTrusted(event)) throw new Error('Untrusted IPC sender');
}

function registerIpcHandlers(): void {
  ipcMain.handle(IPC.getSnapshot, (event) => {
    requireTrusted(event);
    return service?.getSnapshot() ?? safeFailure();
  });

  ipcMain.handle(IPC.subscribe, (event, rawInput: unknown) => {
    requireTrusted(event);
    const input = subscribeInputSchema.parse(rawInput);
    if (!service) return safeFailure();
    const pending: AppEvent[] = [];
    let subscriptionId: string | undefined;
    const result = service.subscribe(input.afterSeq, (appEvent) => {
      if (!subscriptionId) pending.push(appEvent);
      else if (!event.sender.isDestroyed()) event.sender.send(IPC.event, { subscriptionId, event: appEvent });
    });
    if (result.ok && result.value.replay === 'complete') {
      subscriptionId = result.value.subscriptionId;
      rendererSubscriptions.set(subscriptionId, event.sender.id);
      event.sender.once('destroyed', () => {
        if (!subscriptionId) return;
        service?.unsubscribe(subscriptionId);
        rendererSubscriptions.delete(subscriptionId);
      });
      for (const appEvent of pending) event.sender.send(IPC.event, { subscriptionId, event: appEvent });
    }
    return result;
  });

  ipcMain.handle(IPC.unsubscribe, (event, rawInput: unknown) => {
    requireTrusted(event);
    const input = unsubscribeInputSchema.parse(rawInput);
    if (rendererSubscriptions.get(input.subscriptionId) === event.sender.id) {
      service?.unsubscribe(input.subscriptionId);
      rendererSubscriptions.delete(input.subscriptionId);
    }
  });

  ipcMain.handle(IPC.sendCaptainMessage, async (event, rawInput: unknown) => {
    requireTrusted(event);
    const input = sendMessageInputSchema.parse(rawInput);
    if (!service) {
      return {
        status: 'rejected',
        commandId: input.commandId,
        error: { code: 'disconnected', message: 'Firstmate is disconnected.', retryable: true },
      };
    }
    return service.sendCaptainMessage(input);
  });

  ipcMain.handle(IPC.interruptPrimary, async (event, rawInput: unknown) => {
    requireTrusted(event);
    const input = interruptInputSchema.parse(rawInput);
    if (!service) {
      return {
        status: 'rejected',
        commandId: input.commandId,
        error: { code: 'disconnected', message: 'Firstmate is disconnected.', retryable: true },
      };
    }
    return service.interruptPrimary(input);
  });

  ipcMain.handle(IPC.retryConnection, (event) => {
    requireTrusted(event);
    return service?.retryConnection() ?? safeFailure();
  });

  ipcMain.handle(IPC.readArtifact, (event, rawInput: unknown) => {
    requireTrusted(event);
    const input = readArtifactInputSchema.parse(rawInput);
    return service?.readArtifact(input.artifactId) ?? safeFailure();
  });

  ipcMain.handle(IPC.updateSettings, async (event, rawInput: unknown) => {
    requireTrusted(event);
    const patch = publicSettingsPatchSchema.parse(rawInput);
    return service?.updateSettings(patch) ?? safeFailure();
  });

  ipcMain.handle(IPC.focusTask, async (event, rawInput: unknown) => {
    requireTrusted(event);
    const input = focusTaskInputSchema.parse(rawInput);
    return service?.focusTask(input) ?? safeFailure();
  });

  ipcMain.handle(IPC.openExternalHttps, async (event, rawInput: unknown) => {
    requireTrusted(event);
    const input = openExternalInputSchema.parse(rawInput);
    const url = new URL(input.url);
    if (url.protocol !== 'https:' || url.username || url.password) {
      return {
        status: 'rejected',
        commandId: input.commandId,
        error: { code: 'invalid-input', message: 'Only safe HTTPS links can be opened.', retryable: false },
      };
    }
    await shell.openExternal(url.toString());
    return { status: 'accepted', commandId: input.commandId };
  });
}

async function captureRequestedScreenshot(window: BrowserWindow, options: ScreenshotStartupOptions): Promise<void> {
  let ready = false;
  for (let attempt = 0; attempt < 400; attempt += 1) {
    ready = await window.webContents.executeJavaScript(
      "document.documentElement.dataset.appReady === 'true' && document.fonts.status === 'loaded'",
      true,
    );
    if (ready) break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  if (!ready) throw new Error('Renderer did not reach the deterministic screenshot barrier');
  await window.webContents.executeJavaScript("document.documentElement.dataset.screenshot = 'true'", true);
  await window.webContents.executeJavaScript(
    'document.getAnimations().forEach((animation) => animation.finish())',
    true,
  );
  await window.webContents.executeJavaScript(
    'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
    true,
  );
  const output = path.resolve(options.output);
  await mkdir(path.dirname(output), { recursive: true, mode: 0o700 });
  const capturedImage = await window.webContents.capturePage({ x: 0, y: 0, width: options.width, height: options.height });
  const capturedSize = capturedImage.getSize();
  const widthScale = capturedSize.width / options.width;
  const heightScale = capturedSize.height / options.height;
  if (capturedImage.isEmpty() || !Number.isFinite(widthScale) || widthScale <= 0 || widthScale !== heightScale) {
    throw new Error(
      `Captured bitmap was ${capturedSize.width}x${capturedSize.height}; expected the ${options.width}x${options.height} viewport at a uniform device scale.`,
    );
  }
  const image = widthScale === 1
    ? capturedImage
    : capturedImage.resize({ width: options.width, height: options.height, quality: 'best' });
  const size = image.getSize();
  if (image.isEmpty() || size.width !== options.width || size.height !== options.height) {
    throw new Error(`Could not normalize the captured bitmap to ${options.width}x${options.height}.`);
  }
  const temporaryOutput = path.join(path.dirname(output), `.${path.basename(output)}.${process.pid}.tmp`);
  try {
    await writeFile(temporaryOutput, image.toPNG(), { mode: 0o600, flag: 'wx' });
    await rename(temporaryOutput, output);
  } catch (error) {
    await rm(temporaryOutput, { force: true });
    throw error;
  }
  await shutdownApplication(0);
}

async function createWindow(): Promise<void> {
  if (mainWindow || shutdownPromise) return;
  if (!startupOptions) throw new Error('Quarterdeck startup options were not initialized.');
  const scenario = startupOptions.scenario;
  const screenshot = startupOptions.screenshot;
  const fallback = scenario === 'needs-attention' ? { width: 1280, height: 900 } : { width: 1440, height: 1000 };
  const dimensions = screenshot ?? fallback;
  mainWindow = new BrowserWindow({
    width: dimensions.width,
    height: dimensions.height,
    minWidth: 760,
    minHeight: 600,
    useContentSize: Boolean(screenshot),
    enableLargerThanScreen: Boolean(screenshot),
    resizable: !screenshot,
    show: false,
    backgroundColor:
      (screenshot?.theme ?? scenarioSnapshot(scenario).settings.theme) === 'dark' ? '#111512' : '#F3F1EC',
    title: 'Quarterdeck',
    webPreferences: {
      preload: MAIN_WINDOW_PRELOAD_WEBPACK_ENTRY,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      zoomFactor: 1,
      backgroundThrottling: !screenshot,
    },
  });

  const window = mainWindow;
  const senderId = window.webContents.id;
  window.webContents.setZoomFactor(1);
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.on('closed', () => {
    for (const [subscriptionId, ownerId] of rendererSubscriptions) {
      if (ownerId !== senderId) continue;
      service?.unsubscribe(subscriptionId);
      rendererSubscriptions.delete(subscriptionId);
    }
    if (mainWindow === window) mainWindow = undefined;
  });
  window.once('ready-to-show', () => {
    if (!screenshot) mainWindow?.show();
  });
  if (screenshot) {
    window.setContentSize(screenshot.width, screenshot.height, false);
    const [contentWidth, contentHeight] = window.getContentSize();
    if (contentWidth !== screenshot.width || contentHeight !== screenshot.height) {
      throw new Error(
        `BrowserWindow content viewport was ${contentWidth}x${contentHeight}; expected ${screenshot.width}x${screenshot.height}.`,
      );
    }
  }
  await window.loadURL(MAIN_WINDOW_WEBPACK_ENTRY);
  if (screenshot) {
    window.showInactive();
    await captureRequestedScreenshot(window, screenshot);
  }
}

async function activateFromNotification(payload: NativeNotificationPayload): Promise<void> {
  if (shutdownPromise) return;
  if (!mainWindow) await createWindow();
  if (shutdownPromise || !mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    mainWindow.webContents.send(IPC.notificationActivated, payload.target);
  }
}

const nativeNotificationSink: NativeNotificationSink = {
  show(payload) {
    if (!Notification.isSupported()) return;
    const notification = new Notification({ title: payload.title, body: payload.body, silent: false });
    notification.on('click', () => {
      void activateFromNotification(payload).catch((error: unknown) => {
        console.error('Quarterdeck could not activate a notification.', error);
      });
    });
    notification.show();
  },
};

function shutdownApplication(exitCode: number): Promise<void> {
  if (exitCode !== 0) shutdownExitCode = exitCode;
  if (shutdownPromise) return shutdownPromise;

  shutdownPromise = (async () => {
    if (serviceInitializationPromise) {
      try {
        await serviceInitializationPromise;
      } catch {
        shutdownExitCode = 1;
      }
    }
    const activeService = service;
    service = undefined;
    try {
      await activeService?.dispose();
    } catch (error) {
      shutdownExitCode = 1;
      console.error('Quarterdeck service disposal failed.', error);
    }

    if (demoRootCreationPromise) {
      try {
        transientDemoRoot ??= await demoRootCreationPromise;
      } catch {
        shutdownExitCode = 1;
      }
    }
    const demoRoot = transientDemoRoot;
    transientDemoRoot = undefined;
    if (demoRoot) {
      try {
        await rm(demoRoot, { recursive: true, force: true });
      } catch (error) {
        shutdownExitCode = 1;
        console.error(`Could not remove temporary demo data at ${demoRoot}.`, error);
      }
    }
    if (startupOptions?.screenshot) {
      mainWindow?.destroy();
    }
    shutdownReadyToExit = true;
    app.exit(shutdownExitCode);
  })();
  return shutdownPromise;
}

async function initializeApplication(options: StartupOptions): Promise<void> {
  if (options.screenshot) nativeTheme.themeSource = options.screenshot.theme;
  const configuredData = options.dataRoot ?? process.env.QUARTERDECK_DATA_DIR;
  let dataRoot: string;
  if (configuredData) dataRoot = path.resolve(configuredData);
  else if (options.demo) {
    const creation = mkdtemp(path.join(app.getPath('temp'), 'quarterdeck-demo-'));
    demoRootCreationPromise = creation;
    try {
      dataRoot = transientDemoRoot = await creation;
    } finally {
      if (demoRootCreationPromise === creation) demoRootCreationPromise = undefined;
    }
  } else dataRoot = path.join(app.getPath('userData'), 'production-v1');
  if (shutdownPromise) return;
  service = options.demo
    ? new FakeQuarterdeckService(new AtomicJsonStore(dataRoot), new ScenarioClock(), options.scenario)
    : new ProductionQuarterdeckService(new AtomicJsonStore(dataRoot), nativeNotificationSink, {
        settingsOverrides: productionSettingsOverrides(),
      });
  const initialization = service.initialize();
  serviceInitializationPromise = initialization;
  try {
    await initialization;
  } finally {
    if (serviceInitializationPromise === initialization) serviceInitializationPromise = undefined;
  }
  if (shutdownPromise) return;
  if (options.demo && options.screenshot) await service.updateSettings({ theme: options.screenshot.theme });
  registerIpcHandlers();
  await createWindow();
}

try {
  startupOptions = parseStartupOptions(process.argv);
} catch (error) {
  console.error('Quarterdeck rejected invalid startup arguments.', error);
  app.exit(1);
}

if (startupOptions) {
  const options = startupOptions;
  if (options.screenshot) {
    app.disableHardwareAcceleration();
    app.commandLine.appendSwitch('force-device-scale-factor', '1');
    app.commandLine.appendSwitch('force-color-profile', 'srgb');
    app.commandLine.appendSwitch('lang', 'en-US');
  }

  app.on('before-quit', (event) => {
    if (shutdownReadyToExit) return;
    event.preventDefault();
    void shutdownApplication(0);
  });

  const gotLock = options.screenshot || app.requestSingleInstanceLock();
  if (!gotLock) app.exit(options.screenshot ? 1 : 0);
  else {
    app.on('second-instance', () => {
      if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.focus();
      } else void createWindow();
    });

    void app
      .whenReady()
      .then(() => initializeApplication(options))
      .catch((error: unknown) => {
        console.error('Quarterdeck startup failed.', error);
        void shutdownApplication(1);
      });

    app.on('activate', () => {
      if (!mainWindow) void createWindow();
    });

    app.on('window-all-closed', () => {
      if (process.platform !== 'darwin' || options.screenshot) app.quit();
    });
  }
}
