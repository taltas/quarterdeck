# Architecture And Integration

Quarterdeck has three trust zones. The sandboxed React renderer consumes normalized contracts. A narrow preload validates every payload and exposes no raw Electron, Node, filesystem, process, environment, shell, or network API. The Electron main process owns persistence and every privileged integration.

## State Planes

1. **Primary conversation:** one Quarterdeck-owned OpenCode loopback server and exact session. Quarterdeck uses structured health, session, status, message, event, prompt, and interrupt APIs. It never derives conversation truth from terminal text.
2. **Delegated fleet:** `<firstmate-code-root>/bin/fm-fleet-snapshot.sh --json` with explicit `FM_HOME` and `FM_PROJECTS_OVERRIDE`. `fm-fleet-snapshot.v1` owns reconciled task state, queue state, open decisions, endpoint observations, and report pointers.
3. **Presentation integrations:** native notifications and optional cmux focus. Neither can change conversation or fleet truth.

Filesystem notifications are dirty hints only. The fleet source keeps one read in flight, schedules one trailing refresh, polls periodically, validates schema and canonical home, and retains last-known-good state on failure.

## Discovered Firstmate Points

- `FM_HOME` is the private namespace. Quarterdeck requires explicit `QUARTERDECK_*` configuration and does not consume ambient Firstmate variables.
- `fm-fleet-snapshot.sh --json` is the sole production task read boundary. Quarterdeck never drains `.wake-queue` or runs Firstmate session-start, spawn, recover, send, merge, teardown, or notification commands.
- `tasks[].current_state` and `hints.open_decisions` are authoritative. Status lines are history, not current truth. A full attention reconciliation removes resolved items.
- Reports survive worker teardown. The main process resolves opaque artifact IDs to bounded regular files below the canonical Firstmate data root.
- cmux workspace and surface IDs are locators, not identity. Focus validates the recorded association or an unambiguous all-window title match and fails without changing task state.
- An existing or ambiguous Firstmate primary produces observed-only mode. Quarterdeck does not attach to arbitrary TUIs or start a replacement.

## Ownership And Restart

A per-home owner-only Unix socket serializes Quarterdeck starts. The manifest records canonical roots, process PID/start token/executable, endpoint, encrypted credential reference, generation, and exact session ID. Reconnect validates process identity, Firstmate ownership, health, session directory, messages, status, and SSE before publishing ready state. Command ledgers are persisted before dispatch; uncertain sends are never automatically repeated.

Quarterdeck app data contains atomic settings, fleet cache, notification state, primary manifest, command ledger, encrypted local credential material, and redacted logs. Firstmate and OpenCode remain authoritative; Quarterdeck data can be rebuilt.

See [ADR 0002](adr/0002-production-local-integration.md) for the decision and guarded release-smoke boundary.
