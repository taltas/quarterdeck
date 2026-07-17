# Quarterdeck

**A captain's console for Firstmate.**

Quarterdeck is a local-first Electron application for one structured Firstmate conversation and its delegated work. OpenCode supplies the owned primary conversation; Firstmate's read-only fleet snapshot remains task authority.

## Screenshots

| Idle conversation | Two concurrent workers |
| --- | --- |
| ![Quarterdeck idle conversation](docs/assets/screenshots/idle-conversation.png) | ![Quarterdeck with two concurrent workers in dark theme](docs/assets/screenshots/two-workers-dark.png) |

| Captain input required | Report available |
| --- | --- |
| ![Quarterdeck requesting captain input](docs/assets/screenshots/captain-input.png) | ![Quarterdeck showing a completed report](docs/assets/screenshots/report-available.png) |

[Failure](docs/assets/screenshots/task-failure.png) · [Dark theme](docs/assets/screenshots/dark-theme.png) · [Narrow responsive layout](docs/assets/screenshots/narrow-responsive.png)

## Requirements

- Node.js 22.12.0 or newer and npm 11 or newer
- macOS for packaging and the current release target
- Production: a Firstmate checkout containing executable `bin/fm-fleet-snapshot.sh`, `jq`, and OpenCode 1.18.3 or a compatible later 1.x release

## Development

```sh
npm ci
bin/quarterdeck --demo
```

Bare `--demo` creates a fresh temporary app-data directory and removes it on exit. It never discovers or reads a Firstmate home, launches OpenCode, contacts a provider, or connects to cmux. To exercise restart persistence, opt into an isolated directory:

```sh
QUARTERDECK_DATA_DIR=/tmp/quarterdeck-demo bin/quarterdeck --demo --scenario=restart-reconnect
```

The sole source launcher is `bin/quarterdeck`; it forwards options to Electron Forge. `npm run dev` is an alias for the default demo during local development.

### Demo Scenarios

| Scenario | Initial state |
| --- | --- |
| `idle` | Connected conversation with no delegated work |
| `one-worker` | One active scout |
| `two-workers` | Concurrent active and externally waiting work |
| `needs-attention` | Keyed captain input remains open until authoritative closure |
| `task-failure` | Confirmed reconciled worker failure |
| `report-completion` | Durable completion with a safe local report |
| `interruption` | Aborted structured primary output |
| `restart-reconnect` | Persisted completed conversation and task state |
| `disconnected` | Saved state with sending disabled and reconnect available |
| `invalid-install` | Safe production-style setup error |
| `long-content` | Narrow-layout containment fixture |

## Production

Normal launch never treats ambient `FM_HOME`, `FM_ROOT_OVERRIDE`, or `FM_PROJECTS_OVERRIDE` as consent. Configure one explicit home with arguments:

```sh
bin/quarterdeck \
  --firstmate-code-root=/absolute/path/to/firstmate-code \
  --firstmate-home=/absolute/path/to/firstmate-home \
  --projects-directory=/absolute/path/to/firstmate-home/projects \
  --harness-executable=/absolute/path/to/opencode
```

Equivalent explicit variables are `QUARTERDECK_FIRSTMATE_ROOT`, `QUARTERDECK_FIRSTMATE_HOME`, `QUARTERDECK_PROJECTS_DIRECTORY`, and `QUARTERDECK_OPENCODE_EXECUTABLE`. Validated settings persist in Quarterdeck's owner-only application-data directory. In-app folder selection is a known MVP limitation; an unconfigured launch shows safe setup guidance and reads no fleet.

Optional flags include `--default-model`, `--default-profile`, `--cmux-integration=disabled|auto|enabled`, `--cmux-executable`, `--completed-task-visibility=recent|all|hidden`, and `--log-level=error|warn|info|debug`.

## Build And Install

```sh
npm run typecheck
npm test
npm run package
npm run verify:package
npm run make
```

`package` writes the unpacked app below `out/Quarterdeck-darwin-<arch>/`. `make` writes the macOS ZIP below `out/make/zip/darwin/<arch>/`. This MVP build is ad-hoc signed for local use, not Developer ID signed or notarized; public distribution still requires both and must move metadata hardening before the configured signing step.

`npm run screenshots` packages the app and captures only its BrowserWindow against fresh isolated demo roots. It regenerates the intentional release set in `docs/assets/screenshots/`; it never captures the desktop or cmux.

The guarded `npm run smoke:opencode` command requires explicit `QUARTERDECK_REAL_OPENCODE_SMOKE=1`, `QUARTERDECK_FIRSTMATE_ROOT`, and `QUARTERDECK_OPENCODE_EXECUTABLE`. It creates and removes a unique private home below ignored `artifacts/`, strips provider credentials, and proves only local transport behavior.

## Documentation

- [Architecture and Firstmate integration](docs/architecture.md)
- [User guide](docs/user-guide.md)
- [Adding a primary harness adapter](docs/adapter-development.md)
- [Security and privacy model](docs/security.md)
- [Known limitations and roadmap](docs/limitations-and-roadmap.md)
- [Acceptance traceability](docs/traceability.md)
- [ADR 0001: secure fake vertical slice](docs/adr/0001-electron-fake-vertical-slice.md)
- [ADR 0002: production local integration](docs/adr/0002-production-local-integration.md)

Normal tests use temporary homes, fake executables, loopback HTTP/SSE, and fake cmux state. They never connect to a live Firstmate home, real cmux screen, or model provider.
