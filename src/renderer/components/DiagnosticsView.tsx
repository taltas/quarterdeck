import type { DiagnosticsView as Diagnostics, ConnectionView } from '../../shared/contracts';

function healthLabel(health: Diagnostics['health']): string {
  if (health === 'healthy') return 'Current';
  if (health === 'stale') return 'Showing saved state';
  return 'Observation error';
}

export function DiagnosticsView({
  diagnostics,
  connection,
  onClose,
}: {
  diagnostics: Diagnostics;
  connection: ConnectionView;
  onClose: () => void;
}) {
  const home = 'homeLabel' in connection ? connection.homeLabel : 'Not configured';
  const cmuxAvailable = diagnostics.capabilities.some((capability) => capability.toLowerCase().includes('cmux'));

  return (
    <section className="document-view diagnostics-view" aria-labelledby="diagnostics-heading">
      <button className="text-action back-action" type="button" onClick={onClose}>Back to settings</button>
      <span className="eyebrow">Advanced</span>
      <h1 id="diagnostics-heading" tabIndex={-1}>Diagnostics</h1>
      <p className="document-lede">Safe connection and observation details for troubleshooting Quarterdeck.</p>

      <section aria-labelledby="diagnostic-health-heading">
        <h2 id="diagnostic-health-heading">Current health</h2>
        <div className={`diagnostic-health tone-${diagnostics.health === 'healthy' ? 'complete' : diagnostics.health === 'stale' ? 'attention' : 'failure'}`}>
          <span className="status-mark" aria-hidden="true" />
          <strong>{healthLabel(diagnostics.health)}</strong>
        </div>
        <dl className="settings-facts">
          <div><dt>Firstmate home</dt><dd>{home}</dd></div>
          <div><dt>Connection</dt><dd>{connection.state}</dd></div>
          <div><dt>Last event</dt><dd>{diagnostics.lastEventSeq}</dd></div>
        </dl>
      </section>

      <section aria-labelledby="capabilities-heading">
        <h2 id="capabilities-heading">Available capabilities</h2>
        {diagnostics.capabilities.length > 0 ? (
          <ul className="plain-list">
            {diagnostics.capabilities.map((capability) => <li key={capability}>{capability}</li>)}
          </ul>
        ) : <p className="empty-copy">No optional capabilities were reported.</p>}
        {!cmuxAvailable ? (
          <div className="support-panel">
            <strong>Worker inspection in cmux is unavailable</strong>
            <p>Conversation, Crew state, Activity, and reports remain fully usable in Quarterdeck.</p>
          </div>
        ) : null}
      </section>

      <details className="advanced-details">
        <summary>Implementation details</summary>
        <dl>
          <div><dt>Observation mode</dt><dd>{diagnostics.mode}</dd></div>
          <div><dt>Adapter</dt><dd>{diagnostics.adapter}</dd></div>
          <div><dt>State files</dt><dd>{diagnostics.stateFileCount}</dd></div>
          <div><dt>Snapshot contract</dt><dd>qd.app-snapshot.v1</dd></div>
        </dl>
      </details>
    </section>
  );
}
