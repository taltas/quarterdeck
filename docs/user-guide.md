# User Guide

## Connect And Converse

Launch with the explicit production paths shown in the [README](../README.md#production), or use `--demo`. The conversation is the primary surface. Enter sends, Shift+Enter inserts a line, and Command+Enter also sends. A disconnected or observed-only session preserves saved content and the draft but disables sending.

Drop or paste up to 20 images into the composer to attach them. Attachments appear in both the pending composer and the sent message transcript. The current OpenCode backend accepts only text prompts; attached images remain in Quarterdeck's conversation record while the backend receives an appended filename list instead.

`Accepted` means OpenCode accepted a structured command, not that delegated work completed. `Delivery uncertain` is never retried automatically. Use the labeled Interrupt control only while Firstmate is busy; acceptance means an abort was requested, not that every child operation stopped instantly.

## Attention And Work

Crew is grouped into Needs you, In progress, Next, and Recent. Task identity is stable across updates; queue, worker, endpoint, and artifact states remain separate.

Captain input appears inline and in Needs you. Reply focuses the composer with the task and decision key. The prompt remains visible after send and disappears only when a later authoritative fleet snapshot closes it. Confirmed failures appear in Recent; endpoint absence alone is never called failure.

Select a task for outcome, reports, activity, and Advanced provenance. Quarterdeck does not expose spawn, merge, retry-worker, teardown, or recovery controls. Tell Firstmate what outcome you want in conversation.

## Reports And Restart

Select an available report to open bounded sanitized Markdown. Raw HTML, scripts, remote images, unsafe links, traversal, symlinks, binary files, and oversized files are rejected. Safe HTTPS links open through the main process.

Window or renderer restart reconnects to the recorded primary, reconciles structured messages, and refreshes the complete fleet. It does not resend uncertain commands or spawn workers. Explicit Quit stops Quarterdeck observation and notifications; it does not stop Firstmate workers.

## Notifications, Settings, And cmux

Settings control System/Light/Dark theme, text size, event categories, and private notification detail. Native notification activation returns to the relevant task or conversation. Unsigned development builds may not deliver macOS banners; in-app attention remains available.

When a task has a recorded cmux association, Open task in cmux validates the target before focus. If cmux is absent, denied, stale, off-window, or ambiguous, Quarterdeck explains the failure and keeps structured conversation and Crew state usable. It never changes cmux Socket Control Mode or silently switches terminal providers.

Keyboard shortcuts: Command+1 Conversation, Command+2 Crew, Command+Shift+A first captain item, Command+, Settings, and Command+[ Back.
