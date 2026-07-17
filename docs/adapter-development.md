# Adding A Primary Harness Adapter

Implement `PrimarySessionAdapter` in `src/shared/adapters.ts` behind the existing main-process service. Do not add harness imports or transport access to preload or renderer code.

## Contract

- Keep `probe`, `start`, `attach`, and `reconnect` distinct. Reconnect must never silently start a replacement.
- Declare only capabilities the adapter can prove: structured send, events, state, interrupt, resume, or explicit terminal-only capabilities.
- Key singleton ownership by canonical Firstmate home. Persist process start token, executable, exact conversation ID, endpoint, and credential reference before accepting messages.
- Filter events by canonical directory and exact session. Reconcile durable messages and status around event subscription; do not treat SSE as a durable event log.
- Persist command dispatch before transport. Return accepted, rejected, or outcome-unknown; never blindly retry an uncertain non-idempotent action.
- Use native structured interrupt semantics. Never infer delegated task state from primary output.

## Safety

Execute a resolved binary with an argv array and `shell:false`. Build child environments from `safeChildEnvironment`; pass only required process context, explicit Firstmate paths, broker credentials, and approved provider variables. Bound startup output, request bodies, responses, timeouts, diagnostics, and event frames. Apply `Redactor` before logging or renderer publication.

The adapter must not spawn or assign workers, parse terminal output into truth, drain Firstmate notifications, mutate Firstmate files, merge changes, or become a coding harness. Firstmate retains all delegated lifecycle and delivery authority.

## Required Evidence

Add hermetic tests for process identity and ownership races, external-primary observed-only behavior, session create/get/reconnect, exact-session filtering, message reconciliation, uncertain delivery, event loss/duplication, interrupt outcomes, crash-window command journals, redaction, and child environment scope. Add a guarded isolated real smoke before advertising the adapter as production-qualified.
