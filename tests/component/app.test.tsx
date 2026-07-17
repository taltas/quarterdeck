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

  it('makes waiting-for-input visible and focuses a contextual reply', async () => {
    const user = userEvent.setup();
    render(<App bridge={createRendererFakeBridge('needs-attention')} />);
    expect((await screen.findAllByText('Your input is needed')).length).toBeGreaterThan(0);
    await user.click(screen.getByRole('button', { name: 'Reply below' }));
    expect(screen.getByText('Replying to a requested decision')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Message Firstmate' })).toHaveFocus();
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

  it('preserves state and disables sending while disconnected', async () => {
    render(<App bridge={createRendererFakeBridge('disconnected')} />);
    expect(await screen.findByText('Conversation is disconnected. Saved work remains visible.')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Message Firstmate' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeInTheDocument();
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
    expect(await screen.findByRole('heading', { name: 'Command surface' })).toBeInTheDocument();
  });
});
