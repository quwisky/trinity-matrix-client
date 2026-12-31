import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type RoomSummary } from '@trinity/data-access/room-library';
import { render, type ComponentInput } from '@trinity/testing';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { type MatrixLinkClick } from '../matrix-link/matrix-link.directive';
import {
  RoomHeaderComponent,
  type RoomHeaderAction,
} from './room-header.component';
import { roomSummary } from '../testing/room-summary.fixture';

const ROOM: RoomSummary = roomSummary({
  id: '!r:hs',
  accountId: '@me:hs',
  name: 'General',
  memberCount: 2,
});

async function build(inputs: Record<string, unknown> = {}) {
  const actions: RoomHeaderAction[] = [];
  const result = await render(RoomHeaderComponent, {
    inputs: { room: ROOM, ...inputs } as ComponentInput<RoomHeaderComponent>,
    on: { action: (a: RoomHeaderAction) => actions.push(a) },
  });
  const root = result.container as HTMLElement;
  const byId = (id: string) =>
    root.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  return { ...result, root, byId, actions };
}

const topicRoom = (topic: string): RoomSummary => ({ ...ROOM, topic });

describe('RoomHeaderComponent pinned-messages state', () => {
  it('leaves the overflow button plain', async () => {
    const { byId } = await build({ pinnedCount: 3 });
    expect(byId('room-actions-overflow')?.textContent?.trim()).toBe('');
    expect(
      byId('room-actions-overflow')
        ?.querySelector('trn-icon')
        ?.getAttribute('data-variant'),
    ).toBeNull();
  });

  it.each([
    [0, null],
    [2, 'accent'],
  ])(
    'with %i pins the pin icon variant is %s',
    async (pinnedCount, variant) => {
      const { byId } = await build({ pinnedCount });
      expect(
        byId('open-pinned')
          ?.querySelector('trn-icon')
          ?.getAttribute('data-variant') ?? null,
      ).toBe(variant);
    },
  );

  it.each([
    [2, 'Pinned messages (2)'],
    [0, 'Pinned messages'],
  ])('with %i pins the pin button is named %s', async (pinnedCount, name) => {
    const { byId } = await build({ pinnedCount });
    expect(byId('open-pinned')?.getAttribute('aria-label')).toBe(name);
  });
});

describe('RoomHeaderComponent title', () => {
  it('shows a 24px decorative avatar and a divider with the topic', async () => {
    const { root, byId, fixture } = await build({
      room: topicRoom('Release planning'),
    });
    const avatar = root.querySelector('[data-testid="room-title"] trn-avatar');
    expect(avatar?.getAttribute('aria-hidden')).toBe('true');
    expect(
      fixture.debugElement
        .query((d) => d.nativeElement === avatar)
        .componentInstance.exactSize(),
    ).toBe(24);
    expect(byId('room-topic')?.textContent?.trim()).toBe('Release planning');
    expect(byId('room-topic-divider')).not.toBeNull();
  });

  it('omits the divider and topic when the topic is empty', async () => {
    const { byId } = await build();
    expect(byId('room-topic')).toBeNull();
    expect(byId('room-topic-divider')).toBeNull();
  });

  it('points the topic button at the popover', async () => {
    const { root, byId } = await build({ room: topicRoom('Release planning') });
    expect(byId('room-topic')?.tagName).toBe('BUTTON');
    expect(byId('room-topic')?.getAttribute('popovertarget')).toBe(
      'room-topic-popover',
    );
    expect(root.querySelector('#room-topic-popover')).not.toBeNull();
  });

  it('shows markup in the topic as text and links as safe anchors', async () => {
    const { root } = await build({
      room: topicRoom('<img src=x onerror=alert(1)> see https://example.org'),
    });
    const popover = root.querySelector('#room-topic-popover') as HTMLElement;
    expect(popover.querySelector('img')).toBeNull();
    expect(popover.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(
      popover.querySelectorAll(
        'a[href="https://example.org"][target="_blank"][rel~="noopener"]',
      ),
    ).toHaveLength(1);
  });

  it('keeps a permalink in the topic in Trinity, routes it, and closes the topic', async () => {
    const { root, fixture } = await build({
      room: topicRoom('see https://matrix.to/#/!other:hs'),
    });
    const routed: MatrixLinkClick[] = [];
    fixture.componentInstance.matrixLink.subscribe((click) =>
      routed.push(click),
    );
    const popover = root.querySelector('#room-topic-popover') as HTMLElement;
    const hide = vi.fn();
    popover.hidePopover = hide;
    const link = popover.querySelector('a') as HTMLAnchorElement;

    expect(link.hasAttribute('target')).toBe(false);
    link.click();

    expect(routed.map((click) => click.target)).toEqual([
      expect.objectContaining({ kind: 'room', roomIdOrAlias: '!other:hs' }),
    ]);
    expect(hide).toHaveBeenCalled();
  });

  it('opens an external topic link through the same path as a message link', async () => {
    const { root } = await build({
      room: topicRoom('see https://example.org'),
    });
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    try {
      (
        root.querySelector('#room-topic-popover a') as HTMLAnchorElement
      ).click();

      expect(open).toHaveBeenCalledWith(
        'https://example.org/',
        '_blank',
        'noopener,noreferrer',
      );
    } finally {
      open.mockRestore();
    }
  });

  it('treats a literal anchor tag in the topic as text, not a link', async () => {
    const { root } = await build({
      room: topicRoom('<a href="javascript:alert(1)">hi</a>'),
    });
    const popover = root.querySelector('#room-topic-popover') as HTMLElement;
    expect(popover.querySelector('a')).toBeNull();
    expect(popover.textContent).toContain(
      '<a href="javascript:alert(1)">hi</a>',
    );
  });

  it.each([
    ['Release planning', true],
    ['', false],
  ])('with topic %j the name cap is %s', async (topic, capped) => {
    const { root } = await build({ room: topicRoom(topic) });
    expect(
      root
        .querySelector('.title-room')
        ?.classList.contains('title-room--topic'),
    ).toBe(capped);
  });

  it('keeps the heading named but visually empty with no room open', async () => {
    const { root } = await build({ room: null });
    const h1 = root.querySelector('h1') as HTMLElement;
    expect(root.querySelectorAll('h1')).toHaveLength(1);
    expect(h1.querySelector('.sr-only')?.textContent?.trim()).toBe(
      'Trinity Chat',
    );
    expect(h1.querySelector('[data-testid="room-title"]')).toBeNull();
    h1.querySelector('.sr-only')?.remove();
    expect(h1.textContent?.trim()).toBe('');
  });

  it('does not render the topic when compact', async () => {
    const { byId } = await build({
      room: topicRoom('Release planning'),
      compact: true,
    });
    expect(byId('room-topic')).toBeNull();
  });

  it('opens room details from a title button when compact', async () => {
    const compact = await build({ compact: true });
    compact.byId('room-title')?.click();
    expect(compact.byId('room-title')?.tagName).toBe('BUTTON');
    expect(compact.actions).toEqual([{ type: 'settings' }]);
  });

  it('keeps the title plain text when not compact', async () => {
    expect((await build()).byId('room-title')?.tagName).toBe('SPAN');
  });

  it('shows no acting-as chip without an identity', async () => {
    expect((await build()).byId('active-account-chip')).toBeNull();
  });

  it('names the identity in the acting-as chip', async () => {
    const { byId } = await build({
      actingAs: { userId: '@me:hs', name: 'Me', initial: 'M', avatarMxc: null },
    });
    expect(byId('active-account-chip')?.getAttribute('aria-label')).toBe(
      'Acting as Me',
    );
    expect(byId('active-account-chip')?.getAttribute('title')).toBe('@me:hs');
  });
});

describe('RoomHeaderComponent topic popover stylesheet', () => {
  const scss = readFileSync(
    join(__dirname, 'room-header.component.scss'),
    'utf8',
  );

  it('applies anchor positioning and the margin reset only where supported', () => {
    const supports = scss.match(
      /@supports \(top: anchor\(bottom\)\) \{[\s\S]*?\n {2}\}/,
    );
    expect(supports).not.toBeNull();
    for (const decl of ['position-anchor', 'top: anchor(', 'margin: 0']) {
      expect(supports![0]).toContain(decl);
    }
    expect(scss.replace(supports![0], '')).not.toMatch(/anchor\(|margin: 0;/);
  });

  it('leaves the closed popover to the UA display: none', () => {
    const rule = scss.match(/\n {2}\.topic-popover \{[\s\S]*?\n {2}\}/);
    expect(rule).not.toBeNull();
    expect(rule![0]).not.toMatch(/\bdisplay:/);
  });

  it('flips the anchored popover inline when it would overflow', () => {
    expect(scss).toContain('position-try-fallbacks: flip-inline');
  });
});

describe('RoomHeaderComponent actions and search field', () => {
  it('orders threads, pinned, members, the search field, then the overflow', async () => {
    const { byId } = await build();
    const actions = [
      'open-threads',
      'open-pinned',
      'toggle-members',
      'header-search',
      'room-actions-overflow',
    ].map((id) => byId(id) as HTMLElement);
    actions.forEach((el, i) => {
      if (i > 0) {
        expect(
          actions[i - 1].compareDocumentPosition(el) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
      }
    });
  });

  it('moves invite and room settings into the overflow menu', async () => {
    const { byId } = await build();
    expect(byId('invite-people')).toBeNull();
    expect(byId('open-room-settings')).toBeNull();
  });

  it('marks only the open panel button as pressed', async () => {
    const { byId, fixture } = await build();
    const pressed = () =>
      ['open-threads', 'open-pinned', 'toggle-members'].map((id) =>
        byId(id)?.getAttribute('aria-pressed'),
      );
    expect(pressed()).toEqual(['false', 'false', 'false']);
    fixture.componentRef.setInput('surfaceKind', 'threads');
    fixture.detectChanges();
    expect(pressed()).toEqual(['true', 'false', 'false']);
    fixture.componentRef.setInput('surfaceKind', 'pinned');
    fixture.detectChanges();
    expect(pressed()).toEqual(['false', 'true', 'false']);
    fixture.componentRef.setInput('surfaceKind', 'members');
    fixture.detectChanges();
    expect(pressed()).toEqual(['false', 'false', 'true']);
  });

  it('keeps the threads button pressed while a single thread is open', async () => {
    const { byId } = await build({ surfaceKind: 'thread' });
    expect(byId('open-threads')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('names the field after the room', async () => {
    const { byId } = await build();
    expect(byId('header-search')?.getAttribute('placeholder')).toBe(
      'Search General',
    );
  });

  it.each([
    ['back-to-rooms', { type: 'back' }],
    ['open-threads', { type: 'threads' }],
    ['open-pinned', { type: 'pinned' }],
    ['toggle-members', { type: 'members' }],
    ['search-messages', { type: 'search' }],
  ] as const)('emits %s as an action', async (id, expected) => {
    const { byId, actions } = await build();
    byId(id)?.click();
    expect(actions).toEqual([expected]);
  });

  it.each([
    ['overflow-invite-people', 'invite'],
    ['overflow-open-room-settings', 'settings'],
    ['overflow-open-pinned', 'pinned'],
    ['overflow-open-media', 'media'],
    ['overflow-jump-to-date', 'jump-to-date'],
    ['overflow-export-conversation', 'export'],
    ['overflow-toggle-members', 'members'],
    ['overflow-open-system-status', 'system-status'],
    ['overflow-report-room', 'report'],
  ])('emits the %s menu item as %s', async (id, type) => {
    const { byId, actions } = await build({
      invitePermission: { available: true, reason: null },
      canReport: true,
    });
    byId('room-actions-overflow')?.click();
    document.querySelector<HTMLElement>(`[data-testid="${id}"]`)?.click();
    expect(actions).toEqual([{ type }]);
  });

  it('names the report item and leaves it out where reports are not taken', async () => {
    const { byId, fixture } = await build({ canReport: true });
    byId('room-actions-overflow')?.click();
    expect(
      document
        .querySelector('[data-testid="overflow-report-room"]')
        ?.textContent?.trim(),
    ).toBe('Report room');
    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    fixture.componentRef.setInput('canReport', false);
    fixture.detectChanges();
    byId('room-actions-overflow')?.click();
    expect(
      document.querySelector('[data-testid="overflow-report-room"]'),
    ).toBeNull();
  });

  it('flags a system-status problem in the overflow menu', async () => {
    const { byId } = await build({ systemStatusProblems: true });
    byId('room-actions-overflow')?.click();
    expect(
      document.querySelector(
        '[data-testid="overflow-open-system-status"] [aria-label="Needs attention"]',
      ),
    ).not.toBeNull();
  });

  it('offers Needs attention in place of System status while items wait', async () => {
    const { byId, actions } = await build({
      attentionCount: 2,
      systemStatusProblems: true,
    });
    byId('room-actions-overflow')?.click();
    const item = document.querySelector<HTMLElement>(
      '[data-testid="overflow-open-system-status"]',
    )!;

    expect(item.textContent?.trim()).toBe('Needs attention');
    expect(item.querySelector('[aria-label]')).toBeNull();
    item.click();
    expect(actions).toEqual([{ type: 'attention' }]);
  });

  async function type(value: string, inputs: Record<string, unknown> = {}) {
    const built = await build(inputs);
    const field = built.byId('header-search') as HTMLInputElement;
    field.value = value;
    field.dispatchEvent(new Event('input'));
    built.fixture.detectChanges();
    return { ...built, field };
  }

  it('writes the typed query to the model and asks for the search panel', async () => {
    const { fixture, actions } = await type('hello');
    expect(fixture.componentInstance.searchQuery()).toBe('hello');
    expect(actions).toEqual([{ type: 'search' }]);
  });

  it('does not ask again once the search panel is open', async () => {
    const { actions } = await type('hello', { surfaceKind: 'search' });
    expect(actions).toEqual([]);
  });

  it('shows a query set from outside', async () => {
    const { byId, fixture } = await build();
    fixture.componentRef.setInput('searchQuery', 'from panel');
    fixture.detectChanges();
    expect((byId('header-search') as HTMLInputElement).value).toBe(
      'from panel',
    );
  });

  it('focuses the field on focusSearch()', async () => {
    const { root, byId, fixture } = await build();
    document.body.append(root);
    fixture.componentInstance.focusSearch();
    expect(document.activeElement).toBe(byId('header-search'));
    root.remove();
  });

  it('clears and blurs the field on Escape, without letting the key reach the page', async () => {
    const { root, field, fixture } = await type('hello');
    document.body.append(root);
    field.focus();
    let reachedDocument = false;
    document.addEventListener('keydown', () => (reachedDocument = true), {
      once: true,
    });
    field.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    fixture.detectChanges();
    expect(fixture.componentInstance.searchQuery()).toBe('');
    expect(document.activeElement).not.toBe(field);
    expect(reachedDocument).toBe(false);
    root.remove();
  });

  it('lets Escape in an empty field bubble to the page', async () => {
    const { root, field } = await type('');
    document.body.append(root);
    let reachedDocument = false;
    document.addEventListener('keydown', () => (reachedDocument = true), {
      once: true,
    });
    field.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    expect(reachedDocument).toBe(true);
    root.remove();
  });
});

describe('RoomHeaderComponent for a linked room the client does not hold yet', () => {
  const roomActions = [
    'start-call',
    'search-messages',
    'open-threads',
    'open-pinned',
    'toggle-members',
    'room-actions-overflow',
  ];

  it('titles the header "Loading room…" and offers no room-scoped actions', async () => {
    const { root, byId } = await build({ room: null, loading: true });
    expect(root.querySelector('h1')?.textContent).toContain('Loading room…');
    for (const id of roomActions) expect(byId(id), id).toBeNull();
  });
});

describe('RoomHeaderComponent back arrow', () => {
  it('reads "Back to rooms" unless told otherwise, keeping its test id', async () => {
    const { byId } = await build();
    expect(byId('back-to-rooms')?.getAttribute('aria-label')).toBe(
      'Back to rooms',
    );
  });

  it('labels the back arrow Back to inbox from the inbox, else Back to rooms', async () => {
    const { byId, fixture } = await build({ backLabel: 'Back to inbox' });
    const arrow = byId('back-to-rooms');
    expect(arrow?.getAttribute('aria-label')).toBe('Back to inbox');

    fixture.componentRef.setInput('backLabel', 'Back to rooms');
    fixture.detectChanges();

    expect(arrow?.getAttribute('aria-label')).toBe('Back to rooms');
  });

  it('shows the same label as its tooltip', async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const { byId } = await build({ backLabel: 'Back to inbox' });
    const hover = new Event('pointerenter');
    Object.defineProperty(hover, 'pointerType', { value: 'mouse' });

    byId('back-to-rooms')?.dispatchEvent(hover);
    await vi.advanceTimersByTimeAsync(500);

    expect(document.querySelector('[role="tooltip"]')?.textContent).toContain(
      'Back to inbox',
    );
  });
});

describe('RoomHeaderComponent call menu', () => {
  it('is one button named "Start call"', async () => {
    const { byId } = await build();
    const button = byId('start-call') as HTMLButtonElement;
    expect(button.tagName).toBe('BUTTON');
    expect(button.getAttribute('aria-label')).toBe('Start call');
  });

  it.each([
    ['start-voice-call', 'Voice call', false],
    ['start-video-call', 'Video call', true],
  ] as const)(
    'opens a menu whose %s item, "%s", asks for a call',
    async (id, label, video) => {
      const { byId, actions } = await build();
      byId('start-call')?.click();
      const item = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
      expect(item?.textContent?.trim()).toBe(label);
      item?.click();
      expect(actions).toEqual([{ type: 'call', video }]);
    },
  );

  it('offers to join an ongoing call, with the count in its label', async () => {
    const { byId } = await build({ callParticipants: 2 });
    const button = byId('start-call') as HTMLButtonElement;
    expect(button.getAttribute('aria-label')).toBe('Join call · 2');
    expect(button.querySelector('trn-icon')?.getAttribute('data-variant')).toBe(
      'accent',
    );
    button.click();
    expect(
      document.querySelector('[data-testid="start-voice-call"]')?.textContent,
    ).toContain('Join with voice');
    expect(
      document.querySelector('[data-testid="start-video-call"]')?.textContent,
    ).toContain('Join with video');
  });

  it('is disabled with a reason when the server has no calls', async () => {
    const { byId, actions } = await build({
      callAvailable: false,
      room: { ...ROOM, memberCount: 3 },
    });
    const button = byId('start-call') as HTMLButtonElement;
    button.click();
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(
      document.querySelector('[data-testid="start-voice-call"]'),
    ).toBeNull();
    expect(actions).toEqual([]);
  });

  it('gives the reason as its tooltip when the server has no calls', async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const { byId } = await build({
      callAvailable: false,
      room: { ...ROOM, memberCount: 3 },
    });
    const hover = new Event('pointerenter');
    Object.defineProperty(hover, 'pointerType', { value: 'mouse' });

    byId('start-call')?.dispatchEvent(hover);
    await vi.advanceTimersByTimeAsync(500);

    expect(document.querySelector('[role="tooltip"]')?.textContent).toContain(
      "Your server isn't set up for calls",
    );
  });

  it('offers compatible calls in a two-member room', async () => {
    const { byId } = await build();
    byId('start-call')?.click();
    const menu = document.body.textContent;
    expect(menu).toContain('Compatible call');
    expect(menu).toContain('For people on apps without group calls');
    const group = document
      .querySelector('[data-testid="start-legacy-voice-call"]')
      ?.closest('[role="group"]');
    expect(group?.getAttribute('aria-label')).toMatch(/^Compatible call/);
    expect(
      document.querySelector('[data-testid="start-legacy-voice-call"]'),
    ).not.toBeNull();
    expect(
      document.querySelector('[data-testid="start-legacy-video-call"]'),
    ).not.toBeNull();
  });

  it('hides compatible calls in a group room', async () => {
    const { byId } = await build({ room: { ...ROOM, memberCount: 3 } });
    byId('start-call')?.click();
    expect(document.body.textContent).not.toContain('Compatible call');
    expect(
      document.querySelector('[data-testid="start-legacy-voice-call"]'),
    ).toBeNull();
  });

  it('keeps compatible calls usable without an RTC service', async () => {
    const { byId, actions } = await build({ callAvailable: false });
    const button = byId('start-call') as HTMLButtonElement;
    expect(button.getAttribute('aria-disabled')).not.toBe('true');
    button.click();
    const rtcVoice = document.querySelector<HTMLElement>(
      '[data-testid="start-voice-call"]',
    );
    // Focusable, so keyboard and screen-reader users can still reach the reason.
    expect(rtcVoice?.getAttribute('aria-disabled')).toBe('true');
    expect(rtcVoice?.hasAttribute('disabled')).toBe(false);
    rtcVoice?.click();
    (
      document.querySelector(
        '[data-testid="start-legacy-voice-call"]',
      ) as HTMLElement
    ).click();
    expect(actions).toEqual([{ type: 'call', video: false, legacy: true }]);
  });

  it("hides the call button while in this room's call", async () => {
    const { byId } = await build({ inCall: true });
    expect(byId('start-call')).toBeNull();
  });
});

describe('RoomHeaderComponent Jitsi call', () => {
  const JITSI = {
    kind: 'open',
    url: 'https://meet.example.org/StandUp',
    host: 'meet.example.org',
    audioOnly: false,
  } as const;
  const joinItem = () =>
    document.querySelector<HTMLElement>('[data-testid="join-jitsi-call"]');

  it('offers to join the Jitsi call and names where it opens', async () => {
    const { byId, actions } = await build({ jitsi: JITSI });

    byId('start-call')?.click();

    expect(joinItem()?.textContent?.trim()).toBe('Join Jitsi call');
    expect(joinItem()?.getAttribute('aria-label')).toBe(
      'Join Jitsi call, opens meet.example.org in your browser',
    );
    expect(
      document.querySelector('[data-testid="jitsi-call-host"]')?.textContent,
    ).toContain('Opens meet.example.org in your browser');
    joinItem()?.click();
    expect(actions).toEqual([{ type: 'jitsi', url: JITSI.url }]);
  });

  it('keeps the room’s own call items beside the Jitsi call', async () => {
    const { byId } = await build({ jitsi: JITSI });

    byId('start-call')?.click();

    for (const id of ['start-voice-call', 'start-video-call']) {
      expect(document.querySelector(`[data-testid="${id}"]`)).not.toBeNull();
    }
  });

  it('has no Jitsi item in a room without a Jitsi call', async () => {
    const { byId } = await build();

    byId('start-call')?.click();

    expect(joinItem()).toBeNull();
  });

  it('still opens the menu when the server has no calls of its own', async () => {
    const { byId, actions } = await build({
      jitsi: JITSI,
      callAvailable: false,
      room: { ...ROOM, memberCount: 3 },
    });

    byId('start-call')?.click();
    joinItem()?.click();

    expect(actions).toEqual([{ type: 'jitsi', url: JITSI.url }]);
  });

  it('wraps a long host inside the menu instead of clipping it', async () => {
    const { byId } = await build({ jitsi: JITSI });

    byId('start-call')?.click();

    const hostLine = document.querySelector('[data-testid="jitsi-call-host"]');
    expect(hostLine?.classList).toContain('[overflow-wrap:anywhere]');
    expect(hostLine?.classList).toContain('max-w-64');
  });

  it('keeps a Jitsi call that needs a sign-in as a disabled item with the reason', async () => {
    const { byId, actions } = await build({
      jitsi: { kind: 'sign-in-required' },
    });

    byId('start-call')?.click();
    const item = document.querySelector<HTMLElement>(
      '[data-testid="jitsi-call-sign-in-required"]',
    );
    item?.click();

    expect(item?.textContent?.trim()).toBe('Join Jitsi call');
    expect(item?.getAttribute('aria-disabled')).toBe('true');
    expect(document.body.textContent).toContain(
      'needs a sign-in that Trinity Chat cannot provide',
    );
    expect(joinItem()).toBeNull();
    expect(actions).toEqual([]);
  });
});
