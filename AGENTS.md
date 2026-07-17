# Project agent memory

This file is the project's committed home for project-intrinsic agent knowledge: build, test, release, architecture, and sharp-edge notes that should travel with the code.

- Add durable project-specific notes here as they are discovered through real work.
- Use the commands and data-directory controls in `README.md`; normal tests and fake mode must never read a live Firstmate home.
- Preserve the process and authority boundaries recorded in `docs/adr/0001-electron-fake-vertical-slice.md` when adding real adapters.
- `npm run screenshots` packages the app and captures only its BrowserWindow into the intentional release set under `docs/assets/screenshots/`.
- Run `npm run verify:package` after package/make to check the generated plist, signature, and fuse state.
- Production adapter tests are hermetic; the remaining real OpenCode/Firstmate hosting qualification is the guarded release smoke documented in `docs/adr/0002-production-local-integration.md`.

## Maintaining this file

Keep this file for knowledge useful to almost every future agent session in this project.
Do not repeat what the codebase already shows; point to the authoritative file or command instead.
Prefer rewriting or pruning existing entries over appending new ones.
When updating this file, preserve this bar for all agents and keep entries concise.
