// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { createRendererFakeBridge } from '../../src/fixtures/renderer-fake-bridge';
import { App } from '../../src/renderer/app/App';
import { screenshotFixtures } from '../fixtures/screenshot-scenarios';

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('data-app-ready');
  document.documentElement.removeAttribute('data-theme');
});

describe('screenshot renderer fixture entry points', () => {
  it.each(screenshotFixtures)('prepares $id at its stable renderer barrier', async (fixture) => {
    const user = userEvent.setup();
    const bridge = createRendererFakeBridge(fixture.scenario);
    await bridge.updateSettings({ theme: fixture.theme });
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: fixture.viewport.width });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: fixture.viewport.height });
    render(<App bridge={bridge} />);
    await waitFor(() => expect(document.documentElement.dataset.appReady).toBe('true'));

    for (const action of fixture.actions ?? []) {
      if (action.startsWith('open-task:')) {
        await user.click(screen.getAllByRole('button', { name: /Review login failure reporting/i })[0]!);
      } else if (action.startsWith('open-report:')) {
        await user.click(screen.getAllByRole('button', { name: /Login failure reporting recommendation/i })[0]!);
      } else throw new Error(`Unsupported screenshot fixture action: ${action}`);
    }

    expect(document.documentElement.dataset.appReady).toBe('true');
    expect(document.documentElement.dataset.theme).toBe(fixture.theme);
    expect(window.innerWidth).toBe(fixture.viewport.width);
    if (fixture.id === 'report') {
      expect(await screen.findByRole('heading', { name: 'Login failure reporting recommendation', level: 1 })).toBeInTheDocument();
    }
    if (fixture.id === 'disconnected' || fixture.id === 'invalid-install') {
      expect(screen.getByText(/Firstmate (?:is disconnected|could not connect)/i)).toBeInTheDocument();
    }
    if (fixture.id === 'long-content') {
      expect(bridge.inspectSnapshot().conversation.messages.at(-1)?.text.length).toBeGreaterThan(500);
    }
  });
});
