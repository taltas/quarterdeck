import type { ConnectionView, SafeError } from '../../shared/contracts';

export function ConnectionSetup({
  connection,
  error,
  retrying,
  onRetry,
}: {
  connection?: ConnectionView | undefined;
  error?: SafeError | undefined;
  retrying: boolean;
  onRetry: () => void;
}) {
  const connectionError = connection && 'error' in connection ? connection.error : error;

  if (connection?.state === 'unconfigured') {
    return (
      <main className="setup-state">
        <section className="setup-document" aria-labelledby="setup-heading">
          <span className="wordmark">Quarterdeck</span>
          <span className="eyebrow">First connection</span>
          <h1 id="setup-heading">Connect Quarterdeck to Firstmate</h1>
          <p>Connect one explicit Firstmate code root and home to bring its conversation, Crew, and reports into one local console.</p>
          <button type="button" disabled aria-describedby="folder-support">Choose Firstmate folder</button>
          <p className="support-note" id="folder-support">
            Folder selection is not available in-app yet. Relaunch with <code>--firstmate-code-root</code> and <code>--firstmate-home</code>, or use the matching <code>QUARTERDECK_*</code> settings. Ambient <code>FM_HOME</code> is never used as consent.
          </p>
          <p className="privacy-note">Quarterdeck keeps its own state locally and adds no telemetry.</p>
        </section>
      </main>
    );
  }

  const connecting = connection?.state === 'connecting' || (!connection && !connectionError);
  return (
    <main className="setup-state">
      <section className="setup-document" aria-labelledby="setup-heading" aria-busy={connecting || retrying}>
        <span className="wordmark">Quarterdeck</span>
        <span className="eyebrow">Firstmate connection</span>
        <h1 id="setup-heading">{connecting ? 'Connecting to Firstmate' : 'Firstmate could not connect'}</h1>
        <p>{connectionError?.message ?? 'Loading saved conversation and Crew state...'}</p>
        {connecting ? (
          <p className="busy-line" role="status"><span className="busy-indicator" aria-hidden="true" /> Checking the local connection</p>
        ) : null}
        {connectionError?.retryable ? (
          <button type="button" disabled={retrying} onClick={onRetry}>
            {retrying ? 'Trying again...' : 'Try again'}
          </button>
        ) : null}
        {connectionError ? <p className="support-note">Your saved Quarterdeck data remains unchanged.</p> : null}
      </section>
    </main>
  );
}
