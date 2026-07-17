import { contextBridge, ipcRenderer } from 'electron';
import {
  appEventSchema,
  commandReceiptSchema,
  getSnapshotResultSchema,
  focusTaskBridgeResultSchema,
  focusTaskInputSchema,
  interruptInputSchema,
  openExternalInputSchema,
  notificationActivationSchema,
  publicSettingsPatchSchema,
  readArtifactInputSchema,
  readArtifactResultSchema,
  retryConnectionResultSchema,
  sendMessageInputSchema,
  subscribeInputSchema,
  subscribeResultSchema,
  unsubscribeInputSchema,
  updateSettingsResultSchema,
  type AppEvent,
  type BridgeResult,
  type CommandReceipt,
  type NotificationActivation,
  type QuarterdeckBridge,
  type SafeError,
} from '../shared/contracts';
import { IPC } from '../shared/ipc';

const listeners = new Map<string, (event: AppEvent) => void>();
const pendingEvents = new Map<string, AppEvent[]>();
const activationListeners = new Set<(target: NotificationActivation) => void>();
const pendingActivations: NotificationActivation[] = [];

function bridgeFailure(message = 'Quarterdeck could not complete that operation.'): BridgeResult<never> {
  const error: SafeError = { code: 'internal', message, retryable: true };
  return { ok: false, error };
}

function commandFailure(rawInput: unknown, message = 'Quarterdeck rejected an invalid command.'): CommandReceipt {
  const commandId =
    typeof rawInput === 'object' && rawInput !== null && 'commandId' in rawInput && typeof rawInput.commandId === 'string'
      ? rawInput.commandId
      : 'invalid-command';
  return {
    status: 'rejected',
    commandId,
    error: { code: 'invalid-input', message, retryable: false },
  };
}

ipcRenderer.on(IPC.event, (_event, rawEnvelope: unknown) => {
  const envelope = rawEnvelope as { subscriptionId?: unknown; event?: unknown };
  if (typeof envelope.subscriptionId !== 'string') return;
  const appEvent = appEventSchema.safeParse(envelope.event);
  if (!appEvent.success) return;
  const listener = listeners.get(envelope.subscriptionId);
  if (listener) listener(appEvent.data);
  else pendingEvents.set(envelope.subscriptionId, [...(pendingEvents.get(envelope.subscriptionId) ?? []), appEvent.data]);
});

ipcRenderer.on(IPC.notificationActivated, (_event, rawTarget: unknown) => {
  const target = notificationActivationSchema.safeParse(rawTarget);
  if (!target.success) return;
  if (activationListeners.size === 0) {
    pendingActivations.push(target.data);
    if (pendingActivations.length > 10) pendingActivations.shift();
  } else for (const listener of activationListeners) listener(target.data);
});

const bridge: QuarterdeckBridge = {
  async getSnapshot() {
    try {
      return getSnapshotResultSchema.parse(await ipcRenderer.invoke(IPC.getSnapshot));
    } catch {
      return bridgeFailure();
    }
  },
  async subscribe(rawInput, listener) {
    try {
      const input = subscribeInputSchema.parse(rawInput);
      const result = subscribeResultSchema.parse(await ipcRenderer.invoke(IPC.subscribe, input));
      if (result.ok && result.value.replay === 'complete') {
        const subscriptionId = result.value.subscriptionId;
        listeners.set(subscriptionId, listener);
        for (const appEvent of pendingEvents.get(subscriptionId) ?? []) listener(appEvent);
        pendingEvents.delete(subscriptionId);
      }
      return result;
    } catch {
      return bridgeFailure();
    }
  },
  unsubscribe(rawInput) {
    try {
      const input = unsubscribeInputSchema.parse(rawInput);
      listeners.delete(input.subscriptionId);
      pendingEvents.delete(input.subscriptionId);
      void ipcRenderer.invoke(IPC.unsubscribe, input);
    } catch {
      // Invalid subscription identifiers are ignored at this one-way boundary.
    }
  },
  async sendCaptainMessage(rawInput) {
    try {
      const input = sendMessageInputSchema.parse(rawInput);
      return commandReceiptSchema.parse(await ipcRenderer.invoke(IPC.sendCaptainMessage, input));
    } catch {
      return commandFailure(rawInput);
    }
  },
  async interruptPrimary(rawInput) {
    try {
      const input = interruptInputSchema.parse(rawInput);
      return commandReceiptSchema.parse(await ipcRenderer.invoke(IPC.interruptPrimary, input));
    } catch {
      return commandFailure(rawInput);
    }
  },
  async retryConnection() {
    try {
      return retryConnectionResultSchema.parse(await ipcRenderer.invoke(IPC.retryConnection));
    } catch {
      return bridgeFailure();
    }
  },
  async readArtifact(rawInput) {
    try {
      const input = readArtifactInputSchema.parse(rawInput);
      return readArtifactResultSchema.parse(await ipcRenderer.invoke(IPC.readArtifact, input));
    } catch {
      return bridgeFailure('Quarterdeck could not read that report.');
    }
  },
  async updateSettings(rawPatch) {
    try {
      const patch = publicSettingsPatchSchema.parse(rawPatch);
      return updateSettingsResultSchema.parse(await ipcRenderer.invoke(IPC.updateSettings, patch));
    } catch {
      return bridgeFailure('Quarterdeck rejected an invalid setting.');
    }
  },
  async focusTask(rawInput) {
    try {
      const input = focusTaskInputSchema.parse(rawInput);
      return focusTaskBridgeResultSchema.parse(await ipcRenderer.invoke(IPC.focusTask, input));
    } catch {
      return bridgeFailure('Quarterdeck could not focus that task.');
    }
  },
  onNotificationActivation(listener) {
    activationListeners.add(listener);
    for (const target of pendingActivations.splice(0)) listener(target);
    return () => activationListeners.delete(listener);
  },
  async openExternalHttps(rawInput) {
    try {
      const input = openExternalInputSchema.parse(rawInput);
      return commandReceiptSchema.parse(await ipcRenderer.invoke(IPC.openExternalHttps, input));
    } catch {
      return commandFailure(rawInput, 'Quarterdeck could not open that link.');
    }
  },
};

contextBridge.exposeInMainWorld('quarterdeck', bridge);
