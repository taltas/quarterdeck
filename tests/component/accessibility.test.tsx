// @vitest-environment jsdom

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { createRendererFakeBridge } from '../../src/fixtures/renderer-fake-bridge';
import { App } from '../../src/renderer/app/App';

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('data-app-ready');
});

async function tabUntil(user: ReturnType<typeof userEvent.setup>, name: RegExp, maximum = 20): Promise<HTMLElement> {
  for (let index = 0; index < maximum; index += 1) {
    await user.tab();
    const active = document.activeElement;
    if (active instanceof HTMLElement) {
      const labels = 'labels' in active
        ? Array.from((active as HTMLInputElement | HTMLTextAreaElement).labels ?? []).map((label) => label.textContent).join(' ')
        : '';
      const accessibleText = [active.getAttribute('aria-label'), labels, active.textContent].filter(Boolean).join(' ');
      if (name.test(accessibleText)) return active;
    }
  }
  throw new Error(`Did not reach keyboard target ${name}`);
}

describe('renderer accessibility acceptance', () => {
  it('exposes named landmarks, controls, and status text independent of color', async () => {
    render(<App bridge={createRendererFakeBridge('one-worker')} />);
    await screen.findByRole('heading', { name: 'Command surface' });
    expect(screen.getByRole('main')).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Primary' })).toBeInTheDocument();
    expect(screen.getByRole('complementary', { name: 'Context and navigation' })).toBeInTheDocument();
    expect(screen.getByRole('complementary', { name: 'Work' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Message Firstmate' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Review login failure reporting, Working/i })).toHaveTextContent('Working');
    expect(screen.getByRole('status', { name: '' })).toHaveTextContent(/Ready|Connected/);
  });

  it('keeps the primary navigation and composer in a predictable focus order', async () => {
    const user = userEvent.setup();
    render(<App bridge={createRendererFakeBridge('idle')} />);
    await screen.findByRole('heading', { name: 'Command surface' });

    await user.tab();
    expect(screen.getByRole('button', { name: 'Conversation' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Work' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Settings' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('textbox', { name: 'Message Firstmate' })).toHaveFocus();
  });

  it('sends a captain message using only the keyboard', async () => {
    const user = userEvent.setup();
    const bridge = createRendererFakeBridge('idle');
    render(<App bridge={bridge} />);
    await screen.findByRole('heading', { name: 'Command surface' });
    await tabUntil(user, /Message Firstmate/);
    await user.keyboard('Keyboard-only request{Enter}');
    expect(bridge.sentMessages).toMatchObject([{ text: 'Keyboard-only request' }]);
  });

  it('completes the attention reply path using only the keyboard', async () => {
    const user = userEvent.setup();
    const bridge = createRendererFakeBridge('needs-attention');
    render(<App bridge={bridge} />);
    await screen.findByText('Your input is needed');
    const reply = await tabUntil(user, /^Reply below$/u);
    expect(reply).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('textbox', { name: 'Message Firstmate' })).toHaveFocus();
    await user.keyboard('Prioritize end users.{Enter}');
    expect(await screen.findByText('Response sent - awaiting confirmation')).toBeInTheDocument();
  });

  it('opens a task report using only keyboard activation', async () => {
    const user = userEvent.setup();
    render(<App bridge={createRendererFakeBridge('report-completion')} />);
    await screen.findByRole('heading', { name: 'Command surface' });
    const task = await tabUntil(user, /Review login failure reporting/);
    expect(task).toHaveFocus();
    await user.keyboard('{Enter}');
    const report = await tabUntil(user, /Login failure reporting recommendation/);
    expect(report).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('heading', { name: 'Login failure reporting recommendation' })).toBeInTheDocument();
  });

  it('limits transitions to users who have not requested reduced motion', async () => {
    const styles = await readFile(path.join(process.cwd(), 'src/renderer/styles.css'), 'utf8');
    expect(styles).toMatch(/@media \(prefers-reduced-motion: no-preference\)[\s\S]*?transition:/u);
    expect(styles.slice(0, styles.indexOf('@media (prefers-reduced-motion: no-preference)'))).not.toMatch(/\btransition:/u);
    expect(styles).not.toMatch(/\banimation:/u);
  });
});
