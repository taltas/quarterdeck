# ADR 0001: Electron and Fake-Backed Vertical Slice

- Status: Superseded in part by ADR 0002 for production integration
- Date: 2026-07-16

## Context

Quarterdeck needs a first runnable slice that establishes a stable renderer contract before it owns a real OpenCode primary or observes a real Firstmate fleet. Firstmate must remain responsible for classification, delegation, worker lifecycle, recovery, and delivery. The renderer must not gain filesystem, process, terminal, network, or Electron access.

## Decision

Use current Electron with React and TypeScript, packaged by Electron Forge's stable Webpack plugin. The BrowserWindow enables context isolation and sandboxing and disables Node integration. A narrow preload bridge validates every request, response, and event with Zod. Navigation and child windows are denied, and external opening accepts only explicit HTTPS URLs without credentials.

Keep primary conversation and fleet/task state as separate versioned planes in `qd.app-snapshot.v1`. Conversation prose never creates or changes task state. Main-process events are ordered by a persisted cursor, while snapshots remain the reconciliation authority.

Use deterministic fake mode as the application authority for this milestone. It implements stable scenarios, command deduplication, streaming message changes, independent task events, interruption, report access, and restart continuation. Conversation, fleet/workflow state, settings, and event cursor are persisted to separate owner-only files using write, fsync, rename, and directory fsync.

Define these production seams without implementing them yet:

- `PrimarySessionAdapter`: a future Quarterdeck-owned OpenCode server/session using structured send, message reconciliation, events, and abort.
- `FleetSnapshotSource`: a future read-only invocation of `fm-fleet-snapshot.sh --json` with explicit canonical `FM_HOME`, output bounds, timeout, schema validation, and last-known-good retention.

Neither seam contains worker spawn, assignment, merge, teardown, or recovery operations. A later adapter can replace the fake behind the main-process service without changing renderer components or exposing raw integration details.

## Consequences

- The vertical request-to-report path is runnable and deterministic without credentials, network, a live Firstmate home, or cmux.
- Renderer tests run in jsdom through an injected fake bridge and do not require Electron.
- Package-window screenshots are deterministic and never capture the desktop.
- The Forge Webpack path is selected over Forge Vite because the latter remains the less stable integration path for this milestone.
- JSON files are sufficient for the bounded fake state and avoid making SQLite a premature local source of truth.

## Known Limitations

This is the historical limitation set for the original fake-only milestone. See [ADR 0002](0002-production-local-integration.md) and the current [limitations and roadmap](../limitations-and-roadmap.md) for release status.

- No real OpenCode server is launched and no arbitrary existing primary can be attached.
- No real `fm-fleet-snapshot.v1` subprocess or filesystem watcher is connected.
- Native notifications, signing, notarization, cmux focus, and a background helper are not implemented.
- Event history is bounded in memory; restart correctness comes from the persisted authoritative snapshot planes and cursor.
- Interruption acknowledges the primary command only and does not imply delegated work failed or stopped.
- The current package target is macOS and is unsigned.

These limitations are deliberate. The milestone proves the application boundary and fake end-to-end behavior before privileged integrations are introduced.
