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

function contrastRatio(first: string, second: string): number {
  const luminance = (color: string) => {
    const channels = color.slice(1).match(/../gu)?.map((channel) => Number.parseInt(channel, 16) / 255) ?? [];
    const linear = channels.map((channel) =>
      channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4,
    );
    return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!;
  };
  const [lighter, darker] = [luminance(first), luminance(second)].sort((left, right) => right - left);
  return (lighter! + 0.05) / (darker! + 0.05);
}

function themeTokens(styles: string, selector: string): Record<string, string> {
  const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const block = new RegExp(`${escapedSelector}\\s*\\{([^}]*)\\}`, 'u').exec(styles)?.[1];
  if (!block) throw new Error(`Missing theme block ${selector}`);
  return Object.fromEntries(
    [...block.matchAll(/--([a-z-]+):\s*(#[0-9a-f]{6});/gu)].map((match) => [match[1], match[2]]),
  );
}

describe('renderer accessibility acceptance', () => {
  it('exposes named landmarks, controls, and status text independent of color', async () => {
    render(<App bridge={createRendererFakeBridge('one-worker')} />);
    await screen.findByRole('heading', { name: 'Firstmate' });
    expect(screen.getByRole('main')).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Primary' })).toBeInTheDocument();
    expect(screen.getByRole('complementary', { name: 'Context and navigation' })).toBeInTheDocument();
    expect(screen.getByRole('complementary', { name: 'Crew' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Message Firstmate' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Review login failure reporting.*Working/i })).toHaveTextContent('Working');
    expect(screen.getAllByRole('status').some((status) => /ready|connected/iu.test(status.textContent ?? ''))).toBe(true);
  });

  it('keeps the primary navigation and composer in a predictable focus order', async () => {
    const user = userEvent.setup();
    render(<App bridge={createRendererFakeBridge('idle')} />);
    await screen.findByRole('heading', { name: 'Firstmate' });

    await user.tab();
    expect(screen.getByRole('button', { name: 'Conversation' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Crew' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Settings' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('textbox', { name: 'Message Firstmate' })).toHaveFocus();
  });

  it('sends a captain message using only the keyboard', async () => {
    const user = userEvent.setup();
    const bridge = createRendererFakeBridge('idle');
    render(<App bridge={bridge} />);
    await screen.findByRole('heading', { name: 'Firstmate' });
    await tabUntil(user, /Message Firstmate/);
    await user.keyboard('Keyboard-only request{Enter}');
    expect(bridge.sentMessages).toMatchObject([{ text: 'Keyboard-only request' }]);
  });

  it('completes the attention reply path using only the keyboard', async () => {
    const user = userEvent.setup();
    const bridge = createRendererFakeBridge('needs-attention');
    render(<App bridge={bridge} />);
    await screen.findAllByText('Your input is needed');
    const reply = await tabUntil(user, /^Reply with Captain's input$/u);
    expect(reply).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('textbox', { name: 'Message Firstmate' })).toHaveFocus();
    await user.keyboard('Prioritize end users.{Enter}');
    expect((await screen.findAllByText('Response sent - waiting for confirmation')).length).toBeGreaterThan(0);
  });

  it('opens a task report using only keyboard activation', async () => {
    const user = userEvent.setup();
    render(<App bridge={createRendererFakeBridge('report-completion')} />);
    await screen.findByRole('heading', { name: 'Firstmate' });
    const task = await tabUntil(user, /Review login failure reporting/);
    expect(task).toHaveFocus();
    await user.keyboard('{Enter}');
    const report = await tabUntil(user, /Login failure reporting recommendation/);
    expect(report).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('heading', { name: 'Login failure reporting recommendation', level: 1 })).toBeInTheDocument();
  });

  it('limits transitions to users who have not requested reduced motion', async () => {
    const styles = await readFile(path.join(process.cwd(), 'src/renderer/styles.css'), 'utf8');
    expect(styles).toMatch(/@media \(prefers-reduced-motion: no-preference\)[\s\S]*?transition:/u);
    expect(styles.slice(0, styles.indexOf('@media (prefers-reduced-motion: no-preference)'))).not.toMatch(/\btransition:/u);
    expect(styles).not.toMatch(/\banimation:/u);
  });

  it('keeps text-bearing theme token pairs above WCAG AA contrast', async () => {
    const styles = await readFile(path.join(process.cwd(), 'src/renderer/styles.css'), 'utf8');
    for (const tokens of [themeTokens(styles, ':root'), themeTokens(styles, ':root[data-theme="dark"]')]) {
      for (const [foreground, background] of [
        ['text', 'canvas'],
        ['muted', 'canvas'],
        ['accent', 'accent-soft'],
        ['panel', 'accent'],
        ['attention', 'attention-soft'],
        ['failure', 'failure-soft'],
        ['complete', 'complete-soft'],
      ] as const) {
        expect(contrastRatio(tokens[foreground]!, tokens[background]!), `${foreground} on ${background}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('keeps form-control and focus indicators above WCAG non-text contrast', async () => {
    const styles = await readFile(path.join(process.cwd(), 'src/renderer/styles.css'), 'utf8');
    for (const tokens of [themeTokens(styles, ':root'), themeTokens(styles, ':root[data-theme="dark"]')]) {
      expect(contrastRatio(tokens['control-border']!, tokens.surface!), 'control border on surface').toBeGreaterThanOrEqual(3);
      expect(contrastRatio(tokens.focus!, tokens.surface!), 'focus indicator on surface').toBeGreaterThanOrEqual(3);
    }
    expect(styles).toMatch(/\.composer textarea[\s\S]*?border: 1px solid var\(--control-border\)/u);
  });
});
