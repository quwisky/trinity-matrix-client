import { signal } from '@angular/core';
import { render } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import {
  UrlPreviewService,
  type UrlPreview,
} from '@trinity/data-access/timeline';
import { PrivacySettingsService } from '@trinity/platform-native';
import { AVATAR_RESOLVER } from '@trinity/components/generic-content';
import { LinkPreviewComponent } from './link-preview.component';

function preview(over: Partial<UrlPreview> = {}): UrlPreview {
  return {
    url: 'https://example.com',
    title: 'Example',
    description: 'A description',
    imageMxc: null,
    ...over,
  };
}

async function build(
  opts: {
    url?: string;
    enabled?: boolean;
    encrypted?: boolean;
    roomId?: string | null;
    encryptedEnabled?: boolean;
    result?: UrlPreview | null;
    resolveImage?: string | null;
  } = {},
) {
  const result: UrlPreview | null =
    'result' in opts ? (opts.result ?? null) : preview();
  const previewFn = vi.fn(() => of(result));
  const unencryptedFn = vi.fn(() => of(result));
  const resolver = vi.fn(() => of(opts.resolveImage ?? null));
  const { fixture, container } = await render(LinkPreviewComponent, {
    inputs: {
      url: opts.url ?? 'https://example.com',
      encrypted: opts.encrypted ?? false,
      roomId: 'roomId' in opts ? (opts.roomId ?? null) : '!r:hs',
    },
    providers: [
      MockProvider(UrlPreviewService, {
        preview: previewFn,
        previewIfUnencrypted: unencryptedFn,
      }),
      MockProvider(PrivacySettingsService, {
        linkPreviews: signal(opts.enabled ?? true).asReadonly(),
        linkPreviewsInEncrypted: signal(
          opts.encryptedEnabled ?? false,
        ).asReadonly(),
      }),
      { provide: AVATAR_RESOLVER, useValue: resolver },
    ],
  });
  return {
    cmp: fixture.componentInstance,
    container,
    previewFn,
    unencryptedFn,
    resolver,
  };
}

describe('LinkPreviewComponent', () => {
  it('renders the preview card (title, host, description) when one resolves', async () => {
    const { container } = await build();
    const card = container.querySelector('[data-testid=link-preview]');
    expect(card).not.toBeNull();
    expect(card?.getAttribute('href')).toBe('https://example.com');
    expect(container.textContent).toContain('Example');
    expect(container.textContent).toContain('example.com'); // host line
    expect(container.textContent).toContain('A description');
  });

  // The card is a link of its own, and a message must not open a page on the app's own origin.
  it('shows no card for a page on the app’s own origin (no fetch)', async () => {
    const { container, unencryptedFn } = await build({
      url: `${location.origin}/element-call/index.html`,
    });
    expect(container.querySelector('[data-testid=link-preview]')).toBeNull();
    expect(unencryptedFn).not.toHaveBeenCalled();
  });

  it('renders nothing when link previews are turned off (no fetch)', async () => {
    const { container, previewFn, unencryptedFn } = await build({
      enabled: false,
    });
    expect(container.querySelector('[data-testid=link-preview]')).toBeNull();
    expect(previewFn).not.toHaveBeenCalled();
    expect(unencryptedFn).not.toHaveBeenCalled();
  });

  it('asks only once its room is confirmed unencrypted without the encrypted-rooms opt-in', async () => {
    const { previewFn, unencryptedFn } = await build({ roomId: '!plain:hs' });
    expect(unencryptedFn).toHaveBeenCalledWith(
      'https://example.com',
      '!plain:hs',
    );
    expect(previewFn).not.toHaveBeenCalled();
  });

  it('renders nothing when there is no preview to show', async () => {
    const { container } = await build({ result: null });
    expect(container.querySelector('[data-testid=link-preview]')).toBeNull();
  });

  it('does not fetch for an encrypted message without the encrypted-rooms opt-in', async () => {
    const { container, previewFn, unencryptedFn } = await build({
      encrypted: true,
      encryptedEnabled: false,
    });
    expect(previewFn).not.toHaveBeenCalled();
    expect(unencryptedFn).not.toHaveBeenCalled();
    expect(container.querySelector('[data-testid=link-preview]')).toBeNull();
  });

  it('fetches for an encrypted message once the encrypted-rooms opt-in is on', async () => {
    const { container, previewFn } = await build({
      encrypted: true,
      encryptedEnabled: true,
    });
    expect(previewFn).toHaveBeenCalled();
    expect(
      container.querySelector('[data-testid=link-preview]'),
    ).not.toBeNull();
  });

  it('resolves the preview image via the avatar/media resolver', async () => {
    const { cmp, resolver } = await build({
      result: preview({ imageMxc: 'mxc://hs/img' }),
      resolveImage: 'blob:image',
    });
    expect(resolver).toHaveBeenCalledWith('mxc://hs/img', expect.any(Number));
    expect(cmp.imageUrl()).toBe('blob:image');
  });
});
