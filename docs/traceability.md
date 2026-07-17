# Acceptance Traceability

This matrix maps the integration release request to implementation and repeatable evidence. `npm test` is hermetic; manual limitations are stated rather than counted as passes.

| ID | Criterion | Implementation and evidence | Status |
| --- | --- | --- | --- |
| INT-01 | Merge all source histories | Merge commits retain `88e0d3b`, `4b329ad`, and `d27c4b6` as ancestors | Pass |
| INT-02 | Coherent main/preload/renderer contracts | `src/shared/contracts.ts`, `src/main/service.ts`, preload schemas, renderer subscription reconciliation; typecheck and component tests | Pass |
| INT-03 | Authoritative attention lifecycle | Production emits full `attention.reconciled`; renderer replaces the list; component test removes only after authoritative reconciliation | Pass |
| INT-04 | Principal screenshot matrix | `scripts/screenshot-matrix.json`, packaged BrowserWindow capture, seven committed documentation images | Pass |
| INT-05 | Redaction and environment scope | `redaction.ts`, `safeChildEnvironment`, adapter-specific allowlists; canary, fleet, cmux, and OpenCode environment tests | Pass |
| INT-06 | Installation and explicit home | Canonical installation validation; only `QUARTERDECK_*` or explicit flags configure home; ambient Firstmate variables test | Pass |
| INT-07 | Fleet observation | Fixed `fm-fleet-snapshot.sh --json`, schema/home/size/time validation, dirty hints, periodic refresh, last-good cache tests | Pass |
| INT-08 | Owned OpenCode semantics | Process identity, loopback auth, exact session, structured messages/status/events, command journal, interrupt, reconnect tests | Pass; real provider/plugin qualification limited |
| INT-09 | External primary observed-only | Firstmate lock observation and adapter integration test; UI disables sending and explains observation | Pass |
| INT-10 | Reports, notifications, cmux | Safe artifact repository, persisted notification dedupe/activation, all-window cmux focus and graceful fallback tests | Pass; signed notification/manual cmux smoke limited |
| INT-11 | Sole launcher and isolated demo | `bin/quarterdeck`; temporary bare-demo app data; explicit isolated persistence option and fake vertical-slice tests | Pass |
| INT-12 | No terminal parsing or Firstmate mutation | Structural boundary tests; no lifecycle methods or Firstmate mutators; structured OpenCode and fleet only | Pass |
| INT-13 | Clean install, tests, package, make | Clean `npm ci`; typecheck; 24 files/154 tests; packaged screenshots; plist/signature/fuse verification; macOS arm64 make; ZIP integrity | Pass |
| INT-14 | Safe real smoke | 2026-07-16 isolated real OpenCode 1.18.3 transport run proved loopback server, exact session create/get, structured status/message-list/event frames, interrupt admission, and same-server reconnect; ADR 0002 provider/plugin/lock/watcher/restart qualification was deliberately not run | Partial; release hosting qualification required |
| INT-15 | Documentation and name/tagline | README and focused guides; exact product-name/tagline metadata test | Pass |
| INT-16 | Security constraints | Electron sandbox/CSP/fuses, narrow validated preload, fixed argv, bounded artifacts, privacy-safe screenshots, and generated-package verifier | Pass with documented file-protocol fuse limitation |

## Deterministic Acceptance Coverage

| Discovery criterion | Evidence |
| --- | --- |
| QAT-01 empty/disconnected | scenarios, setup/disconnect component tests, application-boundary tests |
| QAT-02 streaming primary reply | fake vertical slice and OpenCode protocol integration |
| QAT-03/04 one and concurrent workers | component scenarios and fleet reconciliation |
| QAT-05 waiting for input | authoritative decision reconciliation and attention component tests |
| QAT-06 failure | failure scenario, status language, screenshot |
| QAT-07 completion/report | report artifact, completed visibility, safe Markdown tests |
| QAT-08 interruption | fake primary and OpenCode accepted/rejected/unknown tests |
| QAT-09 restart | fake persistence and OpenCode command-journal reconnect tests |
| QAT-10 event order/dedupe | subscription replay, interleaved task, and fake-primary tests |
| QAT-11/12 watcher/concurrency | fleet source single-flight and reconciliation fixtures |
| QAT-13 snapshot failure/staleness | fleet source last-known-good tests and stale renderer state |
| QAT-14/15 cmux | stateful contract fake and production adapter unit tests |
| QAT-16 redaction | canary scans, redactor tests, child environment assertions |
| QAT-17 artifact safety | artifact repository and content-security tests |
| QAT-18 screenshots | packaged release matrix under `docs/assets/screenshots` |
| QAT-19 accessibility | keyboard, landmark, focus, reduced-motion, WCAG AA text-token contrast, and WCAG non-text control/focus contrast tests |
| QAT-20 schema compatibility | `fm-fleet-snapshot.v1` validation and additive-field fixture tests |

Honest release limitations are maintained in [Known Limitations And Roadmap](limitations-and-roadmap.md).

## Guarded Transport Smoke

The 2026-07-16 release run used explicit `QUARTERDECK_REAL_OPENCODE_SMOKE=1`, Firstmate code-root, and OpenCode executable values. The script created and removed its private home and emitted:

```json
{"server":"ok","version":"1.18.3","sessionCreate":"ok","structuredStatus":"ok","structuredMessages":"empty-list-ok","structuredEvents":"frame-reconnect-ok","interrupt":"accepted","providerMessage":"not-run","pluginHosting":"not-qualified"}
```

This is transport evidence only, not completion of ADR 0002's hosting qualification.
