// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRendererFakeBridge } from '../../src/fixtures/renderer-fake-bridge';
import { MarkdownContent } from '../../src/renderer/components/MarkdownContent';

afterEach(cleanup);

describe('renderer content security', () => {
  it('sanitizes report Markdown, omits images, and does not activate unsafe links', async () => {
    const user = userEvent.setup();
    const opened = vi.fn();
    render(
      <MarkdownContent
        markdown={'<script>window.fixtureOwned = true</script>\n[unsafe](javascript:alert(1))\n![private](https://example.invalid/private.png)\n[safe](https://example.com/report)'}
        onOpenHttps={opened}
      />,
    );

    expect(document.querySelector('script')).not.toBeInTheDocument();
    expect(screen.getByText('unsafe').closest('button')).toBeNull();
    expect(screen.getByText('Image omitted: private')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'safe' }));
    expect(opened).toHaveBeenCalledWith('https://example.com/report');
  });

  it('rejects URL userinfo and non-HTTPS URLs at the fixture bridge boundary', async () => {
    const bridge = createRendererFakeBridge('idle');
    expect(
      await bridge.openExternalHttps({ url: 'https://user:password@example.com/private', commandId: 'userinfo' }),
    ).toMatchObject({ status: 'rejected', error: { code: 'invalid-input' } });
    expect(
      await bridge.openExternalHttps({ url: 'http://example.com/plaintext', commandId: 'plaintext' }),
    ).toMatchObject({ status: 'rejected', error: { code: 'invalid-input' } });
    expect(bridge.openedUrls).toEqual([]);
  });
});
