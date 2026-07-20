# Known Limitations And Roadmap

## Known Limitations

- The release target is macOS arm64 and the generated app is only ad-hoc signed. Developer ID signing, notarization, stapling, notification qualification, and clean-user Gatekeeper testing remain distribution gates.
- Production supports one explicitly configured home and one Quarterdeck-owned OpenCode primary. In-app folder selection and explicit pairing to arbitrary existing OpenCode TUIs are not implemented.
- An isolated real OpenCode 1.18.3 smoke proves server/session create, structured status and empty message-list reads, event reconnect, native interrupt admission, and same-server session reconnect. Provider-backed messaging and Firstmate plugin hosting were deliberately not exercised without a safe credential/hosting qualification path; protocol-faithful fake tests remain that evidence.
- Quarterdeck supports attaching up to 20 images per message. The current OpenCode backend accepts only text prompts; attached images remain in Quarterdeck's local conversation record while the backend receives an appended filename list instead.
- Closing a window keeps the macOS app alive; explicit Quit stops Quarterdeck but not Firstmate work. There is no launchd helper after Quit.
- A surviving owned server/session reconnects exactly. A replacement server reuses the recorded session ID where OpenCode persistence exposes it, but an in-flight turn may not survive process failure.
- System-wide singleton ownership cannot prevent an unrelated external harness race outside Quarterdeck's per-home lock and Firstmate's PID record.
- cmux focus depends on socket policy, app availability, all-window enumeration, unique titles, and current locators. Failure is presentation-only.
- Native notifications are fully testable only in a signed package. Event history is bounded and not a lossless Firstmate timeline.
- Exactly-once delivery, lossless SSE replay, immediate total interrupt, percentages, ETAs, and terminal captures as semantic transcripts are not promised.
- `npm audit --omit=dev` reports no packaged-runtime dependency vulnerabilities. The current Electron Forge development/build graph still reports 27 audit findings, including 21 high-severity transitive findings; upgrading or replacing that toolchain remains a release-engineering task before accepting untrusted build inputs.
- Electron Forge's packaged renderer currently loads its asar entry through `file:` and therefore retains Electron's file-protocol-extra-privileges fuse. Renderer sandboxing, strict CSP, sender validation, and denied navigation remain enforced; a future custom packaged-resource protocol should remove this fuse dependency.

## Near-Term

1. Complete and record ADR 0002's isolated Firstmate plugin, lock, watcher-wake, representative interrupt, and clean server-restart qualification.
2. Add in-app validated code-root/home selection and safe connection restart.
3. Add signing, notarization, signed notification activation, and clean-account installer qualification.
4. Add direct child-exit observation and persist restart-spanning long-turn timing.

## Optional Future Work

- Launchd session helper, Linux packaging, additional structured primary adapters, explicit external OpenCode pairing, searchable local history, richer tool progress, multiple homes, and opt-in terminal diagnostics.
- Tauri reconsideration only if measured package size or memory becomes a release blocker.
- Direct worker lifecycle, merge, teardown, or recovery controls remain intentionally out of scope.
