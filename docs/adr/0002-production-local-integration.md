# ADR 0002: Production Local Integration

- Status: Accepted
- Date: 2026-07-16

## Context

ADR 0001 established a renderer contract and deterministic fake without reading Firstmate or launching a harness. Production now needs to observe an existing Firstmate fleet and own one structured captain session without taking over Firstmate's worker lifecycle.

Firstmate's supported fleet boundary is the read-only `fm-fleet-snapshot.sh --json` command. Its queue, runtime registration, current worker state, endpoint, concerns, reports, PRs, diagnostics, and consistency evidence are independent dimensions. Filesystem events and terminal output are not fleet truth.

OpenCode 1.18.3 exposes loopback HTTP/SSE for exact session creation, structured messages, prompt admission with caller message IDs, status, and native interruption. Source and protocol-faithful fake tests establish the wire contract, but `opencode serve` has not yet been qualified as a provider-backed Firstmate primary host.

## Decision

Keep the existing application snapshot/event architecture and select the backing service in Electron main:

- `--demo` constructs only the deterministic fake.
- Production requires a validated, explicitly configured Firstmate home.
- Main and preload remain the only privileged boundary; the renderer receives normalized schemas and opaque artifact IDs.

Use one `FirstmateFleetSnapshotSource` per canonical home. It invokes the snapshot executable directly with explicit argv/environment, validates bounded output and canonical roots, normalizes the union of runtime tasks, structured backlog records, and reports, suppresses semantic duplicates, persists a home-scoped last-known-good cache, and combines a single-flight trailing refresh with periodic reconciliation. Filesystem watchers only set the refresh dirty bit.

Use one Quarterdeck-owned OpenCode primary per canonical home. Electron's application lock and an owner-mode per-home Unix socket serialize Quarterdeck ownership. An atomic manifest records process PID, process start token, executable, loopback endpoint, encrypted credential reference, generation, roots, and exact session ID. `start`, `attach`, and `reconnect` remain separate operations. A live or ambiguous mismatched Firstmate lock holder results in observed-only mode; no replacement starts.

Use OpenCode structured HTTP/SSE only for conversation semantics. Messages remain transcript authority after reconnect. Prompt admission uses a deterministic `msg_` ID per session and command. Dispatch is persisted before transport use; an uncertain response is reconciled by message ID and never blindly retried. Interruption uses the native session endpoint and says nothing about delegated workers. Only a process matching the owned manifest may be terminated.

Keep cmux optional and presentation-only. Probe version and access without changing cmux settings. Focus uses recorded task metadata, then all-window exact-title recovery when recorded IDs are stale. Ambiguous, denied, password-gated, down, or unobservable states return explicit unavailable results and cannot modify fleet state.

Deliver native notifications only for captain input, task completion, task failure, and long-turn completion. Persist edge identities to prevent restart duplicates, hide detail by default, and route activation back to the corresponding Quarterdeck view.

Apply one capture-time redaction boundary to logs and bounded diagnostics. Omit complete environments and raw captain messages; remove credentials, sensitive headers/keys, provider patterns, URL userinfo, and unnecessary private paths. OpenCode credentials are encrypted with Electron `safeStorage`; manifests contain only a credential reference.

## Authority Boundaries

Quarterdeck production startup and reconnect may observe the snapshot and control its owned OpenCode session. They never call Firstmate spawn, recovery, teardown, wake draining, merge, task send, or session-start commands. Firstmate remains authoritative for classification, delegation, worker lifecycle, recovery, and delivery. Conversation prose never creates fleet state.

The implementation cannot guarantee a system-wide singleton against an unrelated external harness that races outside Quarterdeck's lock; Firstmate's PID-file lock is not an atomic cross-application mutex. It does guarantee that Quarterdeck does not replace a live or ambiguous holder it observes, and that Quarterdeck restarts reconcile a matching process birth identity and exact session instead of spawning another.

## Verification Boundary

Normal tests use temporary homes, fake executables, loopback HTTP/SSE, injected process identities, and fake cmux responses. They do not access a provider, live Firstmate home, or real cmux socket.

Release qualification still requires an explicit isolated smoke proving all of the following with no production home:

1. `opencode serve` loads the intended Firstmate plugins.
2. The initialized session acquires Firstmate's normal harness-ancestry lock.
3. Watcher wake returns to the exact persisted session.
4. Native interrupt handles representative tool work.
5. A clean server restart reopens the persisted session without creating a worker or replacement primary.

Until that guarded smoke passes, the protocol adapter is implemented and deterministically tested, but provider-backed Firstmate hosting is not claimed as verified.
