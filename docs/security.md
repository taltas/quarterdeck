# Security And Privacy

Quarterdeck is local-first, not offline inference. Firstmate state, reports, conversation text, and diagnostics remain on the local machine, but the user's configured OpenCode provider may process captain messages and tool context. Captain messages may include user-attached images; the current OpenCode backend accepts only text, so attached images remain local in Quarterdeck's conversation record while the backend receives an appended filename list.

## Trust Boundaries

- Renderer: `sandbox:true`, `nodeIntegration:false`, context isolation, strict CSP, denied navigation and new windows.
- Preload: versioned Zod-validated bridge only; no raw IPC, Node, filesystem, process, shell, fetch, environment, or cmux access.
- Main: validates IPC sender and payloads, opens only credential-free HTTPS URLs, and owns all local privileges.
- Children: fixed executables and argv arrays with `shell:false`, bounded output/time, explicit home, and allowlisted environments.
- Package: disables arbitrary ATS loads, removes Electron's unused camera, microphone, audio-capture, and Bluetooth permission descriptions, then ad-hoc re-signs the local build after fuse hardening.

Demo mode uses fresh temporary app data unless an isolated directory is explicitly supplied. Normal mode ignores ambient `FM_HOME` and requires Quarterdeck-specific configuration before reading a fleet or starting OpenCode.

## Credentials And Redaction

The OpenCode loopback server binds to localhost and receives a random password outside argv. Electron encrypted storage protects the persisted credential reference/material. cmux passwords stay in child environment and never argv.

Logs and diagnostics redact known loaded secret values, sensitive keys, bearer headers, cookies, URL userinfo, provider-key patterns, private-key blocks, complete environments, private paths, and raw captain-message fields. Child environments are scoped independently for snapshots, OpenCode, and cmux. Redaction is defense in depth; novel secrets inside user-authored reports or transcripts cannot be guaranteed detectable.

Artifacts are regular bounded files below canonical Firstmate data. Markdown has no raw HTML, remote image fetch, executable links, or `file:` navigation. Screenshot fixtures are synthetic, use isolated demo roots, and capture only the packaged BrowserWindow.

Quarterdeck adds no telemetry. Clearing Quarterdeck app data does not delete Firstmate data, OpenCode sessions, worker worktrees, or cmux workspaces.
