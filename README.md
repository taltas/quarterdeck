# Quarterdeck

Quarterdeck is a local-first Electron command console around Firstmate. It keeps the captain conversation and delegated fleet as separate structured planes: an owned OpenCode session supplies conversation state, while Firstmate's read-only fleet snapshot remains task authority.

## Requirements

- Node.js 22 or newer
- npm 11 or newer
- macOS for the current package target
- Production: Firstmate's `bin/fm-fleet-snapshot.sh`, `jq`, and OpenCode 1.18.3 or a compatible later 1.x release

## Demo Mode

```sh
npm install
bin/quarterdeck --demo
```

`--demo` is deterministic. It does not discover or read a Firstmate home, launch OpenCode, contact a provider, or connect to cmux. Use an isolated data directory or fixed scenario when needed:

```sh
QUARTERDECK_DATA_DIR=/tmp/quarterdeck-demo bin/quarterdeck --demo
bin/quarterdeck --demo --scenario=two-workers
bin/quarterdeck --demo --scenario=needs-attention
```

Available scenarios are `idle`, `one-worker`, `two-workers`, `needs-attention`, `task-failure`, `report-completion`, `interruption`, `restart-reconnect`, and `disconnected`.

## Production Mode

Without `--demo`, Quarterdeck opens in production mode. It requires an explicitly configured Firstmate home before reading fleet state or starting a primary. Configure with arguments:

```sh
bin/quarterdeck \
  --firstmate-code-root=/absolute/path/to/firstmate-code \
  --firstmate-home=/absolute/path/to/firstmate-home \
  --projects-directory=/absolute/path/to/firstmate-home/projects \
  --harness-executable=/absolute/path/to/opencode
```

Equivalent environment settings are `QUARTERDECK_FIRSTMATE_ROOT`, `QUARTERDECK_FIRSTMATE_HOME`, `QUARTERDECK_PROJECTS_DIRECTORY`, and `QUARTERDECK_OPENCODE_EXECUTABLE`. Existing explicit `FM_ROOT_OVERRIDE`, `FM_HOME`, and `FM_PROJECTS_OVERRIDE` are also recognized. Validated settings are persisted below Quarterdeck's owner-only application-data directory.

Additional settings:

- `--preferred-harness=opencode`
- `--default-model=<provider/model>`
- `--default-profile=<agent-profile>`
- `--runtime-backend=firstmate|tmux|cmux|zellij|herdr|orca`
- `--cmux-integration=disabled|auto|enabled`
- `--cmux-executable=/absolute/path/to/cmux`
- `--completed-task-visibility=recent|all|hidden`
- `--log-level=error|warn|info|debug`

Quarterdeck validates the code root, executable snapshot script, and home structure before launching anything. Invalid or incomplete configuration leaves the UI usable but sending disabled.

### Production Boundaries

- Fleet reads execute `<code-root>/bin/fm-fleet-snapshot.sh --json` directly with explicit `FM_HOME`, bounded output, and a timeout. Filesystem notifications only request a new full snapshot.
- Startup and reconnect never call Firstmate spawn, recovery, teardown, wake-drain, send, merge, or session-start scripts.
- Quarterdeck owns at most one OpenCode loopback server and exact persisted session per canonical home. A live or ambiguous external Firstmate primary puts the app in observed-only mode.
- Captain sends use stable OpenCode message IDs. Ambiguous delivery is reconciled from structured messages and is never blindly resent.
- cmux is optional presentation only. Exact recorded metadata or an unambiguous all-window title match is required before focus; failures never affect conversation or fleet state.
- Native notifications cover captain input, task completion/failure, and long-turn completion. Detail is hidden by default and preferences are local.
- Credentials, auth headers, URL userinfo, environment dumps, private paths, provider-key patterns, and raw captain messages are removed from logs and diagnostics.

OpenCode `serve` behavior is covered by a protocol-faithful loopback fake. A guarded release smoke is still required to prove that a real isolated OpenCode server loads Firstmate's tracked primary plugins, watcher wake returns to the same session, representative interruption works, and clean restart reopens the persisted session. Do not claim that provider-backed hosting is qualified until that smoke passes.

## Verification

```sh
npm run typecheck
npm test
npm run test:unit
npm run test:integration
npm run package
npm run make
```

Normal tests use temporary homes, fake executables, loopback HTTP/SSE, and fake cmux state. They never connect to the live Firstmate home, a real cmux socket, or a provider.

`npm run screenshots` packages the app and captures only the Quarterdeck window for deterministic demo scenarios. Generated PNGs are written below ignored `artifacts/screenshots/`; no desktop or cmux content is captured.

## Architecture

- `src/main/` owns settings, installation validation, process/session ownership, OpenCode HTTP/SSE, Firstmate snapshot reconciliation, cmux focus, notifications, redaction, persistence, and Electron lifecycle.
- `src/preload/` exposes the narrow Zod-validated `QuarterdeckBridge`; it exposes no raw Electron, Node, filesystem, process, environment, shell, or network API.
- `src/shared/` contains versioned renderer contracts and adapter seams.
- `src/renderer/` renders only normalized state and opaque artifact references.
- `src/fixtures/` contains deterministic demo scenarios and the browser-test bridge.

See [ADR 0001](docs/adr/0001-electron-fake-vertical-slice.md) for the original fake boundary and [ADR 0002](docs/adr/0002-production-local-integration.md) for the production integration decision.
