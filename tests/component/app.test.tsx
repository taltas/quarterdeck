// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRendererFakeBridge, RendererFakeBridge } from '../../src/fixtures/renderer-fake-bridge';
import { scenarioSnapshot, type ScenarioName } from '../../src/fixtures/scenarios';
import { App } from '../../src/renderer/app/App';
import type { AppSnapshot, CommandReceipt, SendMessageInput } from '../../src/shared/contracts';

function bridgeWithSnapshot(scenario: ScenarioName, change: (snapshot: AppSnapshot) => void): RendererFakeBridge {
  const bridge = createRendererFakeBridge(scenario);
  const snapshot = scenarioSnapshot(scenario);
  change(snapshot);
  bridge.getSnapshot = async () => ({ ok: true, value: structuredClone(snapshot) });
  return bridge;
}

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('data-app-ready');
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.removeAttribute('data-text-size');
  vi.restoreAllMocks();
});

describe('Quarterdeck renderer', () => {
  it('renders the calm conversation and compact Crew rail without Electron', async () => {
    render(<App bridge={createRendererFakeBridge('idle')} />);

    expect(await screen.findByRole('heading', { name: 'Firstmate', level: 1 })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Primary' })).toBeInTheDocument();
    const crew = screen.getByRole('complementary', { name: 'Crew' });
    expect(within(crew).getByText('Nothing needs your action right now.')).toBeInTheDocument();
    expect(within(crew).getByText('Nothing is underway.')).toBeInTheDocument();
    expect(within(crew).getByText('Nothing is queued.')).toBeInTheDocument();
    expect(within(crew).getByText('No recent completions are in the current baseline.')).toBeInTheDocument();
    expect(screen.queryByText(/metric|dashboard/i)).not.toBeInTheDocument();
  });

  it('sends with Enter and Command+Enter, preserves Shift+Enter, and ignores IME Enter', async () => {
    const bridge = createRendererFakeBridge('idle');
    render(<App bridge={bridge} />);
    const composer = await screen.findByRole('textbox', { name: 'Message Firstmate' });

    fireEvent.change(composer, { target: { value: 'composing' } });
    fireEvent.keyDown(composer, { key: 'Enter', isComposing: true });
    expect(bridge.sentMessages).toHaveLength(0);

    fireEvent.keyDown(composer, { key: 'Enter', shiftKey: true });
    expect(bridge.sentMessages).toHaveLength(0);
    expect(composer).toHaveValue('composing');

    fireEvent.change(composer, { target: { value: 'line one\nline two' } });
    fireEvent.keyDown(composer, { key: 'Enter', metaKey: true });
    await waitFor(() => expect(bridge.sentMessages).toHaveLength(1));
    expect(bridge.sentMessages[0]?.text).toBe('line one\nline two');
    expect(composer).toHaveValue('');
  });

  it('previews dropped and pasted images, removes them, and sends the remaining attachments', async () => {
    const user = userEvent.setup();
    const bridge = createRendererFakeBridge('idle');
    render(<App bridge={bridge} />);
    const composer = await screen.findByRole('textbox', { name: 'Message Firstmate' });
    const form = screen.getByRole('form', { name: 'Composer' });
    const dropped = new File(['dropped'], 'dropped.png', { type: 'image/png' });
    const pasted = new File(['pasted'], 'pasted.jpg', { type: 'image/jpeg' });

    fireEvent.drop(form, { dataTransfer: { files: [dropped] } });
    expect(await screen.findByRole('img', { name: 'dropped.png' })).toBeInTheDocument();
    fireEvent.paste(composer, { clipboardData: { files: [pasted] } });
    expect(await screen.findByRole('img', { name: 'pasted.jpg' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Remove dropped.png' }));
    expect(screen.queryByRole('img', { name: 'dropped.png' })).not.toBeInTheDocument();

    await user.type(composer, 'Review this image{enter}');
    await waitFor(() => expect(bridge.sentMessages).toHaveLength(1));
    expect(bridge.sentMessages[0]?.attachments).toEqual([{
      kind: 'image',
      name: 'pasted.jpg',
      mime: 'image/jpeg',
      data: 'cGFzdGVk',
    }]);
    expect(await screen.findByRole('img', { name: 'pasted.jpg' })).toBeInTheDocument();
    expect(screen.queryByLabelText('1 pending image')).not.toBeInTheDocument();
  });

  it('keeps a draft across Crew and Settings navigation and supports keyboard destinations', async () => {
    const user = userEvent.setup();
    render(<App bridge={createRendererFakeBridge('idle')} />);
    const composer = await screen.findByRole('textbox', { name: 'Message Firstmate' });
    await user.type(composer, 'Keep this local draft');

    fireEvent.keyDown(window, { key: '2', metaKey: true });
    expect(await screen.findByRole('heading', { name: 'Crew', level: 1 })).toBeInTheDocument();
    expect(document.querySelector('.primary-region')).toHaveClass('view-work');
    expect(document.querySelector('.desktop-work-rail')).not.toBeInTheDocument();

    fireEvent.keyDown(window, { key: '1', metaKey: true });
    expect(await screen.findByRole('textbox', { name: 'Message Firstmate' })).toHaveValue('Keep this local draft');

    await user.click(screen.getByRole('button', { name: 'Settings' }));
    expect(await screen.findByRole('heading', { name: 'Settings', level: 1 })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Back to conversation' }));
    expect(screen.getByRole('textbox', { name: 'Message Firstmate' })).toHaveValue('Keep this local draft');
  });

  it('restores the transcript scroll offset after navigating away from the conversation', async () => {
    const user = userEvent.setup();
    render(<App bridge={createRendererFakeBridge('idle')} />);
    const transcript = await screen.findByLabelText('Conversation transcript');
    Object.defineProperties(transcript, {
      scrollHeight: { configurable: true, value: 1000 },
      clientHeight: { configurable: true, value: 200 },
    });
    transcript.scrollTop = 360;
    fireEvent.scroll(transcript);

    await user.click(screen.getByRole('button', { name: 'Crew' }));
    await user.click(screen.getByRole('button', { name: 'Conversation' }));

    expect(await screen.findByLabelText('Conversation transcript')).toHaveProperty('scrollTop', 360);
  });

  it('keeps an in-flight send disabled and intact across navigation', async () => {
    const user = userEvent.setup();
    const bridge = createRendererFakeBridge('idle');
    let finish: (receipt: CommandReceipt) => void = () => undefined;
    bridge.sendCaptainMessage = vi.fn((input: SendMessageInput) => new Promise<CommandReceipt>((resolve) => {
      bridge.sentMessages.push(structuredClone(input));
      finish = resolve;
    }));
    render(<App bridge={bridge} />);
    const composer = await screen.findByRole('textbox', { name: 'Message Firstmate' });
    await user.type(composer, 'Wait for this receipt{enter}');
    await waitFor(() => expect(bridge.sendCaptainMessage).toHaveBeenCalledTimes(1));
    expect(composer).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Settings' }));
    await user.click(await screen.findByRole('button', { name: 'Back to conversation' }));
    const restoredComposer = screen.getByRole('textbox', { name: 'Message Firstmate' });
    expect(restoredComposer).toBeDisabled();
    expect(restoredComposer).toHaveValue('Wait for this receipt');

    await act(async () => finish({ status: 'accepted', commandId: bridge.sentMessages[0]?.commandId ?? 'accepted-command' }));
    await waitFor(() => expect(restoredComposer).toBeEnabled());
    expect(restoredComposer).toHaveValue('');
    expect(bridge.sendCaptainMessage).toHaveBeenCalledTimes(1);
  });

  it('keeps interleaved live updates associated with the correct worker key', async () => {
    const bridge = createRendererFakeBridge('two-workers');
    render(<App bridge={bridge} />);
    await screen.findByRole('button', { name: /Review login failure reporting.*Working/i });
    const [auth, release] = bridge.inspectSnapshot().fleet.tasks;
    release!.worker = {
      state: 'working',
      source: 'run-step',
      detail: 'Release task resumed independently',
      observedAt: '2026-07-16T12:10:00.000Z',
    };
    release!.revision = 'release-notes-live-r2';
    bridge.publishTask(release!);
    auth!.worker = {
      state: 'failed',
      source: 'run-step',
      detail: 'Authentication task failed independently',
      observedAt: '2026-07-16T12:11:00.000Z',
    };
    auth!.revision = 'auth-review-live-r2';
    bridge.publishTask(auth!);

    expect(await screen.findByRole('button', { name: /Review login failure reporting.*Failed/i })).toHaveTextContent(
      'Authentication task failed independently',
    );
    expect(screen.getByRole('button', { name: /Trace release note generation.*Working/i })).toHaveTextContent(
      'Release task resumed independently',
    );
  });

  it('applies task status events without a manual refresh', async () => {
    const bridge = createRendererFakeBridge('one-worker');
    render(<App bridge={bridge} />);
    expect(await screen.findByRole('button', { name: /Review login failure reporting.*Working/i })).toBeInTheDocument();
    const task = bridge.inspectSnapshot().fleet.tasks[0]!;
    task.worker = {
      state: 'done',
      source: 'run-step',
      detail: 'Authoritative completion observed',
      observedAt: '2026-07-16T12:10:00.000Z',
    };
    task.queue = { state: 'done' };
    task.revision = 'auth-review-live-complete';
    bridge.publishTask(task);
    expect(await screen.findByRole('button', { name: /Review login failure reporting.*Completed/i })).toBeInTheDocument();
  });

  it('keeps concurrent Crew work independently named, grouped, and keyboard navigable', async () => {
    const user = userEvent.setup();
    render(<App bridge={createRendererFakeBridge('two-workers')} />);
    const crew = await screen.findByRole('complementary', { name: 'Crew' });
    const working = within(crew).getByRole('button', { name: /Review login failure reporting, Atlas, Scout, Working/i });
    const waiting = within(crew).getByRole('button', { name: /Trace release note generation, Beacon, Scout, Waiting on an external event/i });
    expect(working).toBeInTheDocument();
    expect(waiting).toBeInTheDocument();

    working.focus();
    fireEvent.keyDown(working, { key: 'ArrowDown' });
    expect(waiting).toHaveFocus();

    await user.click(waiting);
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Trace release note generation' })).toHaveFocus());
    await user.click(screen.getByRole('button', { name: 'Back to Crew' }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Trace release note generation.*Waiting on an external event/i })).toHaveFocus());
  });

  it('routes Captain input through the composer with the task concern and keeps the prompt visible', async () => {
    const user = userEvent.setup();
    const bridge = createRendererFakeBridge('needs-attention');
    render(<App bridge={bridge} />);
    expect((await screen.findAllByText('Your input is needed')).length).toBeGreaterThan(0);

    await user.click(screen.getByRole('button', { name: "Reply with Captain's input" }));
    expect(screen.getByText((_, element) => Boolean(element?.classList.contains('reply-context') && element.textContent?.includes("Captain's input for Your input is needed")))).toBeInTheDocument();
    const composer = screen.getByRole('textbox', { name: 'Message Firstmate' });
    expect(composer).toHaveFocus();
    await user.type(composer, 'Prioritize the end-user explanation.{enter}');

    await waitFor(() => expect(bridge.sentMessages).toHaveLength(1));
    expect(bridge.sentMessages[0]?.decisionRef).toEqual({
      taskUid: 'demo-home:auth-review',
      key: 'audience',
      verb: 'needs-decision',
    });
    expect(screen.getAllByRole('button', { name: 'Response sent - waiting for confirmation' }).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Your input is needed').length).toBeGreaterThan(0);
  });

  it('removes resolved attention only after an authoritative reconciliation', async () => {
    const user = userEvent.setup();
    const bridge = createRendererFakeBridge('needs-attention');
    render(<App bridge={bridge} />);
    await user.click(await screen.findByRole('button', { name: "Reply with Captain's input" }));
    await user.type(screen.getByRole('textbox', { name: 'Message Firstmate' }), 'Prioritize end users.{enter}');
    expect((await screen.findAllByText('Your input is needed')).length).toBeGreaterThan(0);

    bridge.reconcileAttention([]);
    await waitFor(() => expect(screen.queryByText('Your input is needed')).not.toBeInTheDocument());
  });

  it('shows delivery uncertainty without automatically resending', async () => {
    const user = userEvent.setup();
    const bridge = createRendererFakeBridge('idle');
    bridge.sendCaptainMessage = vi.fn(async (input) => {
      bridge.sentMessages.push(structuredClone(input));
      return {
        status: 'outcome-unknown' as const,
        commandId: input.commandId,
        error: { code: 'delivery-unknown' as const, message: 'The session did not confirm receipt.', retryable: true },
      };
    });
    render(<App bridge={bridge} />);
    const composer = await screen.findByRole('textbox', { name: 'Message Firstmate' });
    await user.type(composer, 'Check this once{enter}');

    expect(await screen.findByText(/Delivery uncertain\. Firstmate may have received this message/)).toBeInTheDocument();
    expect(composer).toHaveValue('');
    expect(bridge.sentMessages).toHaveLength(1);
  });

  it('offers a separately labeled interrupt only while Firstmate is busy', async () => {
    const user = userEvent.setup();
    const bridge = createRendererFakeBridge('idle');
    render(<App bridge={bridge} />);
    const composer = await screen.findByRole('textbox', { name: 'Message Firstmate' });
    await user.type(composer, 'Start a review{enter}');

    const interrupt = await screen.findByRole('button', { name: 'Interrupt Firstmate' });
    expect(screen.getByText('Firstmate is working')).toBeInTheDocument();
    await user.click(interrupt);
    expect(bridge.interrupts).toHaveLength(1);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Interrupt Firstmate' })).not.toBeInTheDocument());
  });

  it('opens a safe report, delegates HTTPS, and restores focus on Back', async () => {
    const user = userEvent.setup();
    const bridge = createRendererFakeBridge('report-completion');
    render(<App bridge={bridge} />);
    const task = await screen.findByRole('button', { name: /Review login failure reporting, Atlas, Scout, Completed/i });
    await user.click(task);
    const reportButton = await screen.findByRole('button', { name: /Login failure reporting recommendation.*Report.*completed/i });
    await user.click(reportButton);

    const reportHeading = await screen.findByRole('heading', { name: 'Login failure reporting recommendation', level: 1 });
    expect(reportHeading).toHaveFocus();
    expect(screen.getByRole('heading', { name: 'Finding', level: 3 })).toBeInTheDocument();
    expect(screen.getByText(/Diagnostic category: credentials_rejected/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'the synthetic reference' }));
    expect(bridge.openedUrls).toEqual(['https://example.com/quarterdeck-demo']);

    await user.click(screen.getByRole('button', { name: 'Back to conversation' }));
    expect(await screen.findByRole('heading', { name: 'Firstmate', level: 1 })).toBeInTheDocument();
    expect(reportButton).toHaveFocus();
  });

  it('focuses a report error and restores the invoking artifact control', async () => {
    const user = userEvent.setup();
    const bridge = createRendererFakeBridge('report-completion');
    bridge.readArtifact = vi.fn(async () => ({
      ok: false as const,
      error: { code: 'artifact-unavailable' as const, message: 'The validated report is no longer available.', retryable: false },
    }));
    render(<App bridge={bridge} />);
    await user.click(await screen.findByRole('button', { name: /Review login failure reporting.*Completed/i }));
    const reportButton = await screen.findByRole('button', { name: /Login failure reporting recommendation.*Report.*completed/i });
    await user.click(reportButton);

    const errorHeading = await screen.findByRole('heading', { name: 'Report unavailable', level: 1 });
    expect(errorHeading).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Try report again' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Back to conversation' }));
    expect(reportButton).toHaveFocus();
  });

  it('opens an artifact link from reconciled Firstmate Markdown without duplicate report text', async () => {
    const user = userEvent.setup();
    render(<App bridge={createRendererFakeBridge('report-completion')} />);
    await user.click(await screen.findByRole('button', { name: 'Open the report' }));
    expect(await screen.findByRole('heading', { name: 'Login failure reporting recommendation', level: 1 })).toBeInTheDocument();
    expect(screen.getAllByText(/credentials_rejected/)).toHaveLength(1);
  });

  it('shows task outcome, reports, Activity, Advanced details, and honest cmux availability', async () => {
    const user = userEvent.setup();
    render(<App bridge={createRendererFakeBridge('report-completion')} />);
    const task = await screen.findByRole('button', { name: /Review login failure reporting.*Completed/i });
    await user.click(task);

    const detailHeading = screen.getByRole('heading', { name: 'Review login failure reporting' });
    await waitFor(() => expect(detailHeading).toHaveFocus());
    expect(screen.getByRole('heading', { name: 'Outcome' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Reports and results' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Activity' })).toBeInTheDocument();
    expect(screen.getByText('4 observed events')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Inspect worker in cmux' })).toBeDisabled();
    expect(screen.getByText(/not associated with cmux/)).toBeInTheDocument();
    expect(screen.getByText('Advanced runtime and paths')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /cancel|stop|retry/i })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Back to Crew' }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Review login failure reporting.*Completed/i })).toHaveFocus());
  });

  it('applies System, Light, and Dark themes and exposes every public notification preference', async () => {
    const user = userEvent.setup();
    const bridge = createRendererFakeBridge('idle');
    render(<App bridge={bridge} />);
    await user.click(await screen.findByRole('button', { name: 'Settings' }));

    await user.click(screen.getByRole('button', { name: 'Dark' }));
    await waitFor(() => expect(document.documentElement).toHaveAttribute('data-theme', 'dark'));
    expect(screen.getByRole('button', { name: 'System' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: 'Light' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: 'Dark' })).toHaveAttribute('aria-pressed', 'true');

    expect(screen.getByRole('checkbox', { name: /Enable notifications/ })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: /Captain decisions and credentials/ })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: /Confirmed failures/ })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: /Reports and pull requests/ })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: /Completed work/ })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: /Hide private detail/ })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: /Completed-task visibility/ })).toBeDisabled();
    expect(screen.getByRole('combobox', { name: 'Diagnostic level' })).toBeDisabled();
  });

  it('provides a safe diagnostics document and graceful cmux-unavailable copy', async () => {
    const user = userEvent.setup();
    render(<App bridge={createRendererFakeBridge('idle')} />);
    await user.click(await screen.findByRole('button', { name: 'Settings' }));
    await user.click(screen.getByRole('button', { name: 'View diagnostics' }));

    expect(await screen.findByRole('heading', { name: 'Diagnostics', level: 1 })).toBeInTheDocument();
    expect(screen.getByText('Worker inspection in cmux is unavailable')).toBeInTheDocument();
    expect(screen.getByText('structured-send')).toBeInTheDocument();
    expect(screen.queryByText(/credential|environment|stderr/i)).not.toBeInTheDocument();
  });

  it('renders a first-run connection document without pretending folder selection is supported', async () => {
    const bridge = bridgeWithSnapshot('idle', (snapshot) => {
      snapshot.connection = { state: 'unconfigured' };
    });
    render(<App bridge={bridge} />);

    expect(await screen.findByRole('heading', { name: 'Connect Quarterdeck to Firstmate', level: 1 })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Choose Firstmate folder' })).toBeDisabled();
    expect(screen.getByText(/Folder selection is not available/)).toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  });

  it('keeps saved content visible for stale and disconnected states with named recovery', async () => {
    const staleBridge = bridgeWithSnapshot('one-worker', (snapshot) => {
      snapshot.diagnostics.health = 'stale';
    });
    const { unmount } = render(<App bridge={staleBridge} />);
    expect(await screen.findByText('Showing saved state')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Review login failure reporting.*Working/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeInTheDocument();
    unmount();

    render(<App bridge={createRendererFakeBridge('disconnected')} />);
    expect(await screen.findByText('Firstmate is disconnected')).toBeInTheDocument();
    expect(screen.getByText('The local Firstmate session is unavailable.')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Message Firstmate' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeInTheDocument();
  });

  it.each([
    [
      'rejected' as const,
      'This adapter cannot interrupt the current turn.',
      { code: 'unsupported' as const, retryable: false },
    ],
    [
      'outcome-unknown' as const,
      'The interrupt may or may not have reached Firstmate.',
      { code: 'delivery-unknown' as const, retryable: true },
    ],
  ])('reports an honestly %s interrupt while work remains active', async (status, message, errorShape) => {
    const user = userEvent.setup();
    const bridge = createRendererFakeBridge('idle');
    render(<App bridge={bridge} />);
    await user.type(await screen.findByRole('textbox', { name: 'Message Firstmate' }), 'Start a review{enter}');
    bridge.setInterruptReceipt({
      status,
      commandId: `interrupt-${status}`,
      error: { ...errorShape, message },
    });
    await user.click(await screen.findByRole('button', { name: 'Interrupt Firstmate' }));
    expect(await screen.findByText(new RegExp(message.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')))).toBeInTheDocument();
    expect(screen.getByRole('button', { name: status === 'outcome-unknown' ? 'Interrupt uncertain' : 'Interrupt Firstmate' })).toBeInTheDocument();
  });

  it('routes queued and live native-notification activations to the requested view', async () => {
    const user = userEvent.setup();
    const bridge = createRendererFakeBridge('one-worker');
    bridge.activateNotification({ kind: 'task', taskUid: 'demo-home:auth-review' });
    render(<App bridge={bridge} />);
    expect((await screen.findAllByRole('heading', { name: 'Review login failure reporting' })).length).toBeGreaterThan(0);

    await user.click(screen.getByRole('button', { name: 'Settings' }));
    expect(await screen.findByRole('heading', { name: 'Settings' })).toBeInTheDocument();
    bridge.activateNotification({ kind: 'conversation' });
    expect(await screen.findByRole('heading', { name: 'Firstmate' })).toBeInTheDocument();
  });

  it('re-establishes live updates after a retryable subscription failure', async () => {
    const user = userEvent.setup();
    const bridge = createRendererFakeBridge('idle');
    const subscribe = bridge.subscribe.bind(bridge);
    let attempts = 0;
    bridge.subscribe = vi.fn(async (input, listener) => {
      attempts += 1;
      if (attempts === 1) {
        return {
          ok: false as const,
          error: { code: 'disconnected' as const, message: 'Live updates stopped.', retryable: true },
        };
      }
      return subscribe(input, listener);
    });
    render(<App bridge={bridge} />);

    expect(await screen.findByText('Live updates are unavailable')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Reconnect' }));
    await waitFor(() => expect(bridge.subscribe).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText('Live updates are unavailable')).not.toBeInTheDocument());
  });

  it('shows a blocking safe error when no application state can be loaded', async () => {
    const bridge = createRendererFakeBridge('idle');
    bridge.getSnapshot = vi.fn(async () => ({
      ok: false as const,
      error: { code: 'invalid-input' as const, message: 'This folder is not a valid Firstmate home.', retryable: false },
    }));
    render(<App bridge={bridge} />);

    expect(await screen.findByRole('heading', { name: 'Firstmate could not connect' })).toBeInTheDocument();
    expect(screen.getByText('This folder is not a valid Firstmate home.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('contains long task and project strings while preserving a complete accessible name', async () => {
    const longTitle = `Review ${'unusually-long-segment-'.repeat(18)}`;
    const longProject = `Project ${'without-breaks'.repeat(24)}`;
    const bridge = bridgeWithSnapshot('one-worker', (snapshot) => {
      const task = snapshot.fleet.tasks[0];
      if (task) {
        task.title = longTitle;
        task.project = longProject;
        task.worker.detail = 'A'.repeat(800);
      }
    });
    render(<App bridge={bridge} />);

    const crew = await screen.findByRole('complementary', { name: 'Crew' });
    const card = within(crew).getByRole('button', { name: new RegExp(`Review unusually-long-segment`) });
    expect(card).toHaveAccessibleName(new RegExp(`${longProject}, Scout, Working`));
    expect(card).not.toHaveAccessibleName(/auth-review/);
    expect(card).toHaveClass('task-card');
  });
});
