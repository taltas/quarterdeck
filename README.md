# Quarterdeck

Quarterdeck is a local-first desktop command console around Firstmate. This first vertical slice is a working Electron application backed by a deterministic fake. It proves the application contract, conversation-to-report flow, restart reconciliation, and renderer without launching OpenCode or reading a Firstmate home.

## Requirements

- Node.js 22 or newer
- npm 11 or newer
- macOS for the current package target

## Development

```sh
npm install
bin/quarterdeck --demo
```

Fake mode is the default development mode. Send any natural-language request to exercise the complete flow: Firstmate streams an opening response, delegates one task, publishes activity and a report, then returns a summary in the conversation.

Use an isolated data directory or open a fixed scenario when needed:

```sh
QUARTERDECK_DATA_DIR=/tmp/quarterdeck-demo bin/quarterdeck --demo
bin/quarterdeck --demo --scenario=two-workers
bin/quarterdeck --demo --scenario=needs-attention
```

Available scenarios are `idle`, `one-worker`, `two-workers`, `needs-attention`, `task-failure`, `report-completion`, `interruption`, `restart-reconnect`, and `disconnected`.

## Verification

```sh
npm run typecheck
npm test
npm run test:unit
npm run test:integration
npm run package
npm run make
```

`npm run screenshots` packages the app and captures only the Quarterdeck window for `idle`, `two-workers`, and `needs-attention`. Generated PNGs are written below `artifacts/screenshots/` and are intentionally ignored by Git. No desktop or cmux content is captured.

## Architecture

- `src/main/` owns Electron, persistence, external-link validation, and the fake application service.
- `src/preload/` exposes the narrow Zod-validated `QuarterdeckBridge`; it exposes no raw Electron or Node API.
- `src/shared/` contains versioned contracts, runtime schemas, adapter seams, and status language.
- `src/renderer/` imports only shared contracts and renders against an injected bridge.
- `src/fixtures/` contains deterministic scenarios and the browser-test bridge.

State is stored in four mode-`0600` atomic JSON files below Electron's application-data directory, whose directory is mode `0700`. Set `QUARTERDECK_DATA_DIR` to relocate it. The fake state is authoritative for this milestone; no live Firstmate files, credentials, terminal sessions, or model providers are accessed.

The OpenCode primary-session and Firstmate fleet-snapshot boundaries are interfaces only in this milestone. See [ADR 0001](docs/adr/0001-electron-fake-vertical-slice.md) for the intended production boundaries and known limitations.
