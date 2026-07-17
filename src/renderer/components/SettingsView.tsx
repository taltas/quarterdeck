import type { PublicSettings, QuarterdeckBridge } from '../../shared/contracts';

export function SettingsView({
  bridge,
  settings,
  onClose,
}: {
  bridge: QuarterdeckBridge;
  settings: PublicSettings;
  onClose: () => void;
}) {
  return (
    <section className="document-view" aria-labelledby="settings-heading">
      <button className="text-action back-action" type="button" onClick={onClose}>Back to conversation</button>
      <span className="eyebrow">Local preferences</span>
      <h1 id="settings-heading">Settings</h1>
      <section>
        <h2>Appearance</h2>
        <fieldset>
          <legend>Theme</legend>
          <div className="segmented-control">
            {(['system', 'light', 'dark'] as const).map((theme) => (
              <button
                type="button"
                aria-pressed={settings.theme === theme}
                key={theme}
                onClick={() => void bridge.updateSettings({ theme })}
              >
                {theme[0]?.toUpperCase()}{theme.slice(1)}
              </button>
            ))}
          </div>
        </fieldset>
      </section>
      <section>
        <h2>Text</h2>
        <fieldset>
          <legend>Text size</legend>
          <div className="segmented-control">
            {(['default', 'larger'] as const).map((textSize) => (
              <button
                type="button"
                aria-pressed={settings.textSize === textSize}
                key={textSize}
                onClick={() => void bridge.updateSettings({ textSize })}
              >
                {textSize === 'default' ? 'Default' : 'Larger'}
              </button>
            ))}
          </div>
        </fieldset>
      </section>
      <section>
        <h2>Privacy</h2>
        <p>Operational data stays local in Firstmate, OpenCode, and owner-only Quarterdeck files. Quarterdeck adds no telemetry.</p>
        <label>
          <input
            type="checkbox"
            checked={settings.notifications.enabled}
            onChange={(event) => void bridge.updateSettings({ notifications: { enabled: event.target.checked } })}
          />
          Allow native notifications
        </label>
        <label>
          <input
            type="checkbox"
            checked={settings.notifications.hideDetail}
            onChange={(event) => void bridge.updateSettings({ notifications: { hideDetail: event.target.checked } })}
          />
          Hide private detail in notifications
        </label>
      </section>
      <details className="advanced-details">
        <summary>Advanced diagnostics</summary>
        <p>Adapter details are available in the local diagnostic snapshot.</p>
        <p>Contract: qd.app-snapshot.v1</p>
      </details>
    </section>
  );
}
