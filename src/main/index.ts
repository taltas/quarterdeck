import { app, BrowserWindow, ipcMain, nativeTheme, shell, type IpcMainInvokeEvent } from 'electron';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  interruptInputSchema,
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
]);

let mainWindow: BrowserWindow | undefined;
let service: FakeQuarterdeckService | undefined;
const rendererSubscriptions = new Map<string, number>();

function argumentValue(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv.find((argument) => argument.startsWith(prefix))?.slice(prefix.length);
}

function selectedScenario(): ScenarioName {
  const candidate = argumentValue('scenario');
  return candidate && validScenarios.has(candidate as ScenarioName) ? (candidate as ScenarioName) : 'idle';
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
      else event.sender.send(IPC.event, { subscriptionId, event: appEvent });
    });
    if (result.ok && result.value.replay === 'complete') {
      subscriptionId = result.value.subscriptionId;
      rendererSubscriptions.set(subscriptionId, event.sender.id);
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

async function captureRequestedScreenshot(window: BrowserWindow): Promise<void> {
  const output = argumentValue('capture-screenshot');
  if (!output) return;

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
  await window.webContents.executeJavaScript(
    'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
    true,
  );
  await mkdir(path.dirname(output), { recursive: true, mode: 0o700 });
  const image = await window.webContents.capturePage();
  await writeFile(output, image.toPNG(), { mode: 0o600 });
  app.quit();
}

async function createWindow(): Promise<void> {
  const scenario = selectedScenario();
  const screenshot = Boolean(argumentValue('capture-screenshot'));
  const dimensions = scenario === 'needs-attention' ? { width: 1280, height: 900 } : { width: 1440, height: 1000 };
  mainWindow = new BrowserWindow({
    ...dimensions,
    minWidth: 760,
    minHeight: 600,
    show: false,
    backgroundColor: scenarioSnapshot(scenario).settings.theme === 'dark' ? '#111512' : '#F3F1EC',
    title: 'Quarterdeck',
    webPreferences: {
      preload: MAIN_WINDOW_PRELOAD_WEBPACK_ENTRY,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event) => event.preventDefault());
  mainWindow.on('closed', () => {
    mainWindow = undefined;
  });
  mainWindow.once('ready-to-show', () => {
    if (!screenshot) mainWindow?.show();
  });
  await mainWindow.loadURL(MAIN_WINDOW_WEBPACK_ENTRY);
  if (screenshot) {
    mainWindow.showInactive();
    await captureRequestedScreenshot(mainWindow);
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    const screenshotTheme = argumentValue('screenshot-theme');
    if (screenshotTheme === 'light' || screenshotTheme === 'dark') nativeTheme.themeSource = screenshotTheme;
    const configuredData = argumentValue('quarterdeck-data-dir') ?? process.env.QUARTERDECK_DATA_DIR;
    const dataRoot = configuredData
      ? path.resolve(configuredData)
      : path.join(app.getPath('userData'), 'fake-v1', selectedScenario());
    service = new FakeQuarterdeckService(new AtomicJsonStore(dataRoot), new ScenarioClock(), selectedScenario());
    await service.initialize();
    if (screenshotTheme === 'light' || screenshotTheme === 'dark') {
      await service.updateSettings({ theme: screenshotTheme });
    }
    registerIpcHandlers();
    await createWindow();
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' || argumentValue('capture-screenshot')) app.quit();
});

app.on('before-quit', () => {
  service?.dispose();
});
