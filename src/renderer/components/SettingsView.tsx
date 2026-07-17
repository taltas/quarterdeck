import { useEffect, useState } from 'react';
import type {
  ConnectionView,
  DiagnosticsView,
  PublicSettings,
  PublicSettingsPatch,
  QuarterdeckBridge,
} from '../../shared/contracts';

function mergeSettings(settings: PublicSettings, patch: PublicSettingsPatch): PublicSettings {
  return {
    theme: patch.theme ?? settings.theme,
    textSize: patch.textSize ?? settings.textSize,
    notifications: {
      enabled: patch.notifications?.enabled ?? settings.notifications.enabled,
      decisions: patch.notifications?.decisions ?? settings.notifications.decisions,
      failures: patch.notifications?.failures ?? settings.notifications.failures,
      artifacts: patch.notifications?.artifacts ?? settings.notifications.artifacts,
      completions: patch.notifications?.completions ?? settings.notifications.completions,
      hideDetail: patch.notifications?.hideDetail ?? settings.notifications.hideDetail,
    },
  };
}

export function SettingsView({
  bridge,
  settings,
  connection,
  diagnostics,
  onClose,
  onOpenDiagnostics,
}: {
  bridge: QuarterdeckBridge;
  settings: PublicSettings;
  connection: ConnectionView;
  diagnostics: DiagnosticsView;
  onClose: () => void;
  onOpenDiagnostics: () => void;
}) {
  const [displaySettings, setDisplaySettings] = useState(settings);
  const [updating, setUpdating] = useState<string>();
  const [settingsError, setSettingsError] = useState<string>();

  useEffect(() => setDisplaySettings(settings), [settings]);

  const update = async (label: string, patch: PublicSettingsPatch): Promise<void> => {
    if (updating) return;
    const previous = displaySettings;
    const next = mergeSettings(previous, patch);
    setDisplaySettings(next);
    setUpdating(label);
    setSettingsError(undefined);
    document.documentElement.dataset.theme = next.theme;
    document.documentElement.dataset.textSize = next.textSize;
    try {
      const result = await bridge.updateSettings(patch);
      if (result.ok) setDisplaySettings(result.value);
      else {
        setDisplaySettings(previous);
        setSettingsError(result.error.message);
        document.documentElement.dataset.theme = previous.theme;
        document.documentElement.dataset.textSize = previous.textSize;
      }
    } catch {
      setDisplaySettings(previous);
      setSettingsError('Quarterdeck could not save that setting. Your previous preference is still active.');
      document.documentElement.dataset.theme = previous.theme;
      document.documentElement.dataset.textSize = previous.textSize;
    } finally {
      setUpdating(undefined);
    }
  };

  const home = 'homeLabel' in connection ? connection.homeLabel : 'Not configured';
  const notifications = displaySettings.notifications;

  return (
    <section className="document-view settings-view" aria-labelledby="settings-heading" aria-busy={Boolean(updating)}>
      <button className="text-action back-action" type="button" onClick={onClose}>Back to conversation</button>
      <span className="eyebrow">Local preferences</span>
      <h1 id="settings-heading" tabIndex={-1}>Settings</h1>
      <p className="document-lede">Adjust Quarterdeck without changing how Firstmate chooses or runs work.</p>
      {settingsError ? <p className="field-error settings-error" role="alert">{settingsError}</p> : null}

      <section aria-labelledby="general-heading">
        <h2 id="general-heading">General</h2>
        <div className="setting-row">
          <div><strong>Firstmate home</strong><span>{home}</span><span>The validated folder path is not exposed to this renderer.</span></div>
          <button type="button" className="secondary-button" disabled>Change folder</button>
        </div>
        <div className="setting-row">
          <div><strong>Primary session</strong><span>{connection.state === 'ready' ? 'Quarterdeck-managed connection' : 'Not connected'}</span><span>Session choice is not exposed by the current bridge.</span></div>
          <button type="button" className="secondary-button" disabled>Choose session</button>
        </div>

        <fieldset className="setting-fieldset">
          <legend>Theme</legend>
          <div className="segmented-control">
            {(['system', 'light', 'dark'] as const).map((theme) => (
              <button
                type="button"
                aria-pressed={displaySettings.theme === theme}
                disabled={Boolean(updating)}
                key={theme}
                onClick={() => void update('theme', { theme })}
              >
                {theme[0]?.toUpperCase()}{theme.slice(1)}
              </button>
            ))}
          </div>
        </fieldset>

        <fieldset className="setting-fieldset">
          <legend>Text size</legend>
          <div className="segmented-control">
            {(['default', 'larger'] as const).map((textSize) => (
              <button
                type="button"
                aria-pressed={displaySettings.textSize === textSize}
                disabled={Boolean(updating)}
                key={textSize}
                onClick={() => void update('text size', { textSize })}
              >
                {textSize === 'default' ? 'Default' : 'Larger'}
              </button>
            ))}
          </div>
        </fieldset>

        <label className="disabled-setting">
          <input type="checkbox" disabled />
          <span><strong>Completed-task visibility</strong><small>Not configurable through this connection. Recent outcomes remain visible.</small></span>
        </label>
      </section>

      <section aria-labelledby="notifications-heading">
        <h2 id="notifications-heading">Notifications</h2>
        <p className="section-intro">Choose which captain-relevant outcomes may notify you. In-app attention remains available when native notifications are unavailable.</p>
        <label className="check-setting">
          <input
            type="checkbox"
            checked={notifications.enabled}
            disabled={Boolean(updating)}
            onChange={(event) => void update('notifications', { notifications: { enabled: event.target.checked } })}
          />
          <span><strong>Enable notifications</strong><small>Master preference for Quarterdeck notifications.</small></span>
        </label>
        {([
          ['decisions', 'Captain decisions and credentials'],
          ['failures', 'Confirmed failures'],
          ['artifacts', 'Reports and pull requests'],
          ['completions', 'Completed work'],
          ['hideDetail', 'Hide private detail in notification text'],
        ] as const).map(([key, label]) => (
          <label className="check-setting nested-setting" key={key}>
            <input
              type="checkbox"
              checked={notifications[key]}
              disabled={!notifications.enabled || Boolean(updating)}
              onChange={(event) => void update(label, { notifications: { [key]: event.target.checked } })}
            />
            <span>{label}</span>
          </label>
        ))}
        <p className="support-note">Notification health and testing are not exposed by this bridge.</p>
      </section>

      <section aria-labelledby="integrations-heading">
        <h2 id="integrations-heading">Integrations</h2>
        <div className="support-panel">
          <strong>Firstmate owns worker choices</strong>
          <p>Harness, model, profile, backend, and worktree preferences are selected by Firstmate. Quarterdeck does not override them.</p>
        </div>
        <div className="setting-row">
          <div><strong>Worker inspection in cmux</strong><span>Unavailable through this connection</span><span>Conversation, Crew, Activity, and reports continue to work without cmux.</span></div>
          <button type="button" className="secondary-button" disabled>Configure cmux</button>
        </div>
      </section>

      <section aria-labelledby="privacy-heading">
        <h2 id="privacy-heading">Privacy</h2>
        <p>Quarterdeck keeps its settings, saved Crew state, report reads, and diagnostics in owner-only local files and adds no telemetry.</p>
        <p>Captain messages and tool context can still be processed by the model provider configured for Firstmate. Local-first does not mean offline inference.</p>
        <div className="setting-row">
          <div><strong>Quarterdeck cache</strong><span>Cache controls are not exposed by this connection. Firstmate data is never deleted here.</span></div>
          <button type="button" className="secondary-button" disabled>Clear cache</button>
        </div>
      </section>

      <section aria-labelledby="advanced-settings-heading">
        <h2 id="advanced-settings-heading">Advanced</h2>
        <label className="disabled-select">
          <span>Diagnostic level</span>
          <select disabled aria-describedby="diagnostic-level-note"><option>Not configurable</option></select>
        </label>
        <p className="support-note" id="diagnostic-level-note">Quarterdeck exposes only the safe diagnostic detail supplied by the bridge.</p>
        <div className="setting-row">
          <div><strong>Diagnostics</strong><span>{diagnostics.health === 'healthy' ? 'Current' : diagnostics.health === 'stale' ? 'Showing saved state' : 'Observation error'}</span></div>
          <button type="button" className="secondary-button" onClick={onOpenDiagnostics}>View diagnostics</button>
        </div>
      </section>
    </section>
  );
}
