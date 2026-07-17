export const IPC = {
  getSnapshot: 'quarterdeck:get-snapshot',
  subscribe: 'quarterdeck:subscribe',
  unsubscribe: 'quarterdeck:unsubscribe',
  event: 'quarterdeck:event',
  sendCaptainMessage: 'quarterdeck:send-captain-message',
  interruptPrimary: 'quarterdeck:interrupt-primary',
  retryConnection: 'quarterdeck:retry-connection',
  readArtifact: 'quarterdeck:read-artifact',
  updateSettings: 'quarterdeck:update-settings',
  focusTask: 'quarterdeck:focus-task',
  notificationActivated: 'quarterdeck:notification-activated',
  openExternalHttps: 'quarterdeck:open-external-https',
} as const;
