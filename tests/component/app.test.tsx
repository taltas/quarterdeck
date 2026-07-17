// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { createRendererFakeBridge } from '../../src/fixtures/renderer-fake-bridge';
import { App } from '../../src/renderer/app/App';

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('data-app-ready');
});

describe('Quarterdeck renderer', () => {
  it('renders the calm three-region idle state without Electron', async () => {
    render(<App bridge={createRendererFakeBridge('idle')} />);
    expect(await screen.findByRole('heading', { name: 'Command surface' })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Primary' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Work' })).toBeInTheDocument();
    expect(screen.getByText('Nothing needs your action right now.')).toBeInTheDocument();
    expect(screen.getByText('Nothing is underway.')).toBeInTheDocument();
    expect(screen.getByText('Nothing is queued.')).toBeInTheDocument();
  });

  it('uses Enter to send and preserves Shift+Enter content', async () => {
    const bridge = createRendererFakeBridge('idle');
    render(<App bridge={bridge} />);
    const composer = await screen.findByRole('textbox', { name: 'Message Firstmate' });
    fireEvent.change(composer, { target: { value: 'line one' } });
    fireEvent.keyDown(composer, { key: 'Enter', shiftKey: true });
    expect(bridge.sentMessages).toHaveLength(0);

    fireEvent.change(composer, { target: { value: 'line one\nline two' } });
    fireEvent.keyDown(composer, { key: 'Enter' });
    await waitFor(() => expect(bridge.sentMessages).toHaveLength(1));
    expect(bridge.sentMessages[0]?.text).toBe('line one\nline two');
    expect(composer).toHaveValue('');
  });

  it('keeps two worker cards and their states independently visible', async () => {
    render(<App bridge={createRendererFakeBridge('two-workers')} />);
    const work = await screen.findByRole('complementary', { name: /work/i });
    expect(within(work).getByRole('button', { name: /Review login failure reporting, Working/i })).toBeInTheDocument();
    expect(
      within(work).getByRole('button', { name: /Trace release note generation, Waiting on an external event/i }),
    ).toBeInTheDocument();
  });

  it('keeps interleaved live updates associated with the correct worker key', async () => {
    const bridge = createRendererFakeBridge('two-workers');
    render(<App bridge={bridge} />);
    await screen.findByRole('button', { name: /Review login failure reporting, Working/i });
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

    expect(await screen.findByRole('button', { name: /Review login failure reporting, Failed/i })).toHaveTextContent(
      'Authentication task failed independently',
    );
    expect(screen.getByRole('button', { name: /Trace release note generation, Working/i })).toHaveTextContent(
      'Release task resumed independently',
    );
  });

  it('applies task status events without a manual refresh', async () => {
    const bridge = createRendererFakeBridge('one-worker');
    render(<App bridge={bridge} />);
    expect(await screen.findByRole('button', { name: /Review login failure reporting, Working/i })).toBeInTheDocument();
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
    expect(await screen.findByRole('button', { name: /Review login failure reporting, Completed/i })).toBeInTheDocument();
  });

  it('makes waiting-for-input visible and focuses a contextual reply', async () => {
    const user = userEvent.setup();
    render(<App bridge={createRendererFakeBridge('needs-attention')} />);
    expect((await screen.findAllByText('Your input is needed')).length).toBeGreaterThan(0);
    await user.click(screen.getByRole('button', { name: 'Reply below' }));
    expect(screen.getByText('Replying to a requested decision')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Message Firstmate' })).toHaveFocus();
  });

  it('keeps requested input prominent after sending while authoritative confirmation is pending', async () => {
    const user = userEvent.setup();
    render(<App bridge={createRendererFakeBridge('needs-attention')} />);
    await user.click(await screen.findByRole('button', { name: 'Reply below' }));
    await user.type(screen.getByRole('textbox', { name: 'Message Firstmate' }), 'Prioritize end users.{enter}');
    expect(await screen.findByText('Response sent - awaiting confirmation')).toBeInTheDocument();
    expect(screen.getByText('Your input is needed')).toBeInTheDocument();
  });

  it('opens a report and delegates safe HTTPS links to the bridge', async () => {
    const user = userEvent.setup();
    const bridge = createRendererFakeBridge('report-completion');
    render(<App bridge={bridge} />);
    await user.click(await screen.findByRole('button', { name: /Review login failure reporting, Completed/i }));
    const reportButton = await screen.findByRole('button', { name: /Login failure reporting recommendation/i });
    await user.click(reportButton);
    expect(await screen.findByRole('heading', { name: 'Login failure reporting recommendation' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'the synthetic reference' }));
    expect(bridge.openedUrls).toEqual(['https://example.com/quarterdeck-demo']);
  });

  it('offers interrupt only while the primary session is working', async () => {
    const user = userEvent.setup();
    const bridge = createRendererFakeBridge('idle');
    render(<App bridge={bridge} />);
    const composer = await screen.findByRole('textbox', { name: 'Message Firstmate' });
    await user.type(composer, 'Start a review{enter}');
    const interrupt = await screen.findByRole('button', { name: 'Interrupt' });
    await user.click(interrupt);
    expect(bridge.interrupts).toHaveLength(1);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Interrupt' })).not.toBeInTheDocument());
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
    await user.click(await screen.findByRole('button', { name: 'Interrupt' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(screen.getByRole('button', { name: 'Interrupt' })).toBeInTheDocument();
  });

  it('preserves state and disables sending while disconnected', async () => {
    render(<App bridge={createRendererFakeBridge('disconnected')} />);
    expect(await screen.findByText('Conversation is disconnected. Saved work remains visible.')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Message Firstmate' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeInTheDocument();
  });
});
