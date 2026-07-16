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
        <h2>Privacy</h2>
        <p>Conversation, work state, settings, and event cursors remain in owner-only local files. Quarterdeck adds no telemetry.</p>
      </section>
      <details className="advanced-details">
        <summary>Advanced diagnostics</summary>
        <p>Adapter: deterministic fake</p>
        <p>Contract: qd.app-snapshot.v1</p>
      </details>
    </section>
  );
}
