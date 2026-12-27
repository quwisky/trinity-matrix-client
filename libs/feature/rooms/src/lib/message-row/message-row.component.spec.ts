import { type DebugElement, type Provider, signal } from '@angular/core';
import { By } from '@angular/platform-browser';
import { TestBed } from '@angular/core/testing';
import { TrnTooltip } from '@trinity/components/generic-content';
import { fireEvent, render, screen, waitFor } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { of } from 'rxjs';
import {
  MediaPipeline,
  type PresentedMediaReference,
} from '@trinity/data-access/media';
import { IdentityPresenceService } from '@trinity/data-access/identity';
import {
  TimelineAvatarPresencePreference,
  TimelineMessageWidthPreference,
  UrlPreviewService,
  type ThreadSummary,
} from '@trinity/data-access/timeline';
import { type PresenceState } from '@trinity/util/matrix';
import {
  DateTimeFormatService,
  PrivacySettingsService,
} from '@trinity/platform-native';
import { HostFileExportService } from '@trinity/runtime/host';
import {
  MessageRowComponent,
  type MessageRow,
  type MessageRowAction,
  type MessageRowCaps,
} from './message-row.component';
import { TimelineScrollActivity } from '../shared/timeline-scroll-activity';
import { type UndecryptableFix } from '../shared/undecryptable-fix.service';
import { messageRow as row } from '../testing/message-view.fixture';

/** Build a row caps object, overriding only the flags a test cares about. */
const caps = (over: Partial<MessageRowCaps> = {}): MessageRowCaps => ({
  editable: false,
  deletable: false,
  canPin: false,
  pinned: false,
  canThread: true,
  canQuote: false,
  canRespond: true,
  saveMedia: null,
  canForward: true,
  readOnly: false,
  ...over,
});

/** A download-only file attachment — `kind:'file'` skips the async thumbnail
 * resolve, so the row renders synchronously in jsdom. */
function fileMedia(
  overrides: Partial<PresentedMediaReference> = {},
): PresentedMediaReference {
  return {
    id: 'presented-media-file',
    kind: 'file',
    filename: 'doc.pdf',
    mimeType: 'application/pdf',
    ...overrides,
  } as PresentedMediaReference;
}

function summary(overrides: Partial<ThreadSummary> = {}): ThreadSummary {
  return {
    rootEventId: '$1',
    rootPreview: 'the root',
    rootSenderName: 'Alice',
    replyCount: 3,
    latestReplyTs: 1000,
    latestActivityTs: 1000,
    latestReplyPreview: 'a reply',
    latestReplySenderName: 'Bob',
    participants: [],
    rootShield: null,
    latestReplyShield: null,
    unreadCount: 0,
    highlight: false,
    ...overrides,
  };
}

const presenceEnabled = signal(true);
// What the service reports right now; like the real peek it is read untracked, so a change
// reaches the row only through a revision bump.
let reported: PresenceState | null = null;
const presenceRevision = signal(0);
const peekDetails = vi.fn((_userId: string) =>
  reported
    ? {
        state: reported,
        statusMessage: '',
        lastActiveAt: null,
        currentlyActive: false,
      }
    : null,
);

describe('MessageRowComponent', () => {
  beforeEach(() => {
    presenceEnabled.set(true);
    reported = null;
    peekDetails.mockClear();
  });

  function renderRow(
    inputs: {
      row: MessageRow;
      threadSummary?: ThreadSummary | null;
      caps?: MessageRowCaps;
      runExpanded?: boolean;
      undecryptableFix?: UndecryptableFix | null;
    },
    on: {
      toggleRun?: () => void;
      action?: (action: MessageRowAction) => void;
      senderClick?: (anchor: HTMLElement) => void;
    } = {},
    extraProviders: Provider[] = [],
  ) {
    return render(MessageRowComponent, {
      inputs,
      on,
      // The media branch renders <trn-media-attachment>, and a previewUrl renders
      // <trn-link-preview>, which inject these.
      providers: [
        MockProvider(MediaPipeline, {
          resolveMedia: () => of(''),
          downloadMedia: () => of({ blob: new Blob(), filename: 'doc.pdf' }),
        }),
        MockProvider(HostFileExportService, {
          save: () => of({ kind: 'completed' as const }),
        }),
        MockProvider(UrlPreviewService, { preview: () => of(null) }),
        MockProvider(PrivacySettingsService, {
          linkPreviews: signal(true).asReadonly(),
          linkPreviewsInEncrypted: signal(false).asReadonly(),
        }),
        MockProvider(TimelineAvatarPresencePreference, {
          enabled: presenceEnabled.asReadonly(),
        }),
        MockProvider(IdentityPresenceService, {
          peekDetails,
          revision: presenceRevision.asReadonly(),
        }),
        ...extraProviders,
      ],
    });
  }

  it('does not name a row by what its spoiler hides', async () => {
    const { fixture } = await renderRow({
      row: row({
        body: 'who? the butler did it',
        html: 'who? <span data-mx-spoiler>the butler did it</span>',
      }),
    });

    expect(fixture.componentInstance.rowLabel()).toContain(': who? Spoiler');
    expect(fixture.componentInstance.rowLabel()).not.toContain('butler');
  });

  it('names a location without a body the way its card does', async () => {
    const { fixture } = await renderRow({
      row: row({
        kind: 'location',
        body: '',
        location: { lat: 52.51, lng: 13.38, label: '' },
      }),
    });

    expect(fixture.componentInstance.rowLabel()).toContain(': Shared location');
  });

  // The load-bearing test for #22: the format preference must reach an already-rendered row.
  //
  // This is exactly what a pure pipe cannot do. `| date:` caches on its input, and a
  // timestamp never changes — so `transform()` would be skipped, the preference signal never
  // re-read, and (worse) the view's producer link trimmed on the next pass, leaving the row
  // permanently deaf to the setting rather than merely stale once. Reading the signal through
  // a method invoked from the template re-registers the dependency every pass.
  describe('date and time format', () => {
    /** Local wall-clock instant, so the assertions hold in any timezone. */
    const AFTERNOON = new Date(2026, 6, 24, 15, 45).getTime();

    it('re-renders a row when the format changes, with no input changing', async () => {
      const only = row({ timestamp: AFTERNOON });
      const { container, fixture } = await renderRow({ row: only });
      const format = TestBed.inject(DateTimeFormatService);

      format.setTimeFormat('h12');
      fixture.detectChanges();
      const before = container.querySelector('.msg__time')?.textContent?.trim();
      expect(before).toContain('3:45');

      format.setTimeFormat('h24');
      fixture.detectChanges();

      const after = container.querySelector('.msg__time')?.textContent?.trim();
      expect(after).toContain('15:45');
      expect(after).not.toBe(before);
      // The row object is untouched — an OnPush view refreshed purely because its own
      // template read a signal that changed.
      expect(fixture.componentInstance.row()).toBe(only);
    });

    it('shows only the time in the header, with the full date as tooltip and datetime', async () => {
      const ts = Date.UTC(2026, 9, 5, 18, 56);
      const { container } = await renderRow({ row: row({ timestamp: ts }) });
      const fmt = TestBed.inject(DateTimeFormatService);
      const time = container.querySelector(
        '.msg__head time.msg__time',
      ) as HTMLElement;

      expect(time.textContent?.trim()).toBe(fmt.time(ts));
      expect(time.getAttribute('datetime')).toBe(new Date(ts).toISOString());

      fireEvent.pointerEnter(time, { pointerType: 'mouse' });
      await waitFor(() => {
        const found = document.body.querySelector('.cdk-overlay-container');
        expect(found?.textContent).toContain(fmt.dateTime(ts));
      });
    });

    // Each tooltip registers window keydown and scroll listeners and a focus monitor, and a
    // timeline builds rows continuously while it scrolls, so the time's tooltip is created when
    // a mouse or pen first reaches the row rather than when the row is built.
    describe('time tooltip mounting', () => {
      const ts = Date.UTC(2026, 9, 5, 18, 56);
      // Only the time's: the hover toolbar that mounts with the row has its own.
      const tooltips = (fixture: { debugElement: DebugElement }) =>
        fixture.debugElement
          .queryAll(By.directive(TrnTooltip))
          .filter((el) => el.nativeElement.tagName === 'TIME');

      it('is not created while the row is only scrolled past', async () => {
        const { fixture } = await renderRow({ row: row({ timestamp: ts }) });

        expect(tooltips(fixture)).toHaveLength(0);
      });

      it('is created when a mouse reaches the row, and still opens', async () => {
        const { container, fixture } = await renderRow({
          row: row({ timestamp: ts }),
        });
        fireEvent.pointerEnter(container.querySelector('.msg') as HTMLElement, {
          pointerType: 'mouse',
        });
        fixture.detectChanges();

        expect(tooltips(fixture)).toHaveLength(1);
      });

      it('receives the entry when the mouse lands straight on the time', async () => {
        const { container, fixture } = await renderRow({
          row: row({ timestamp: ts }),
        });
        const time = container.querySelector('time') as HTMLElement;
        const enter = vi.spyOn(HTMLElement.prototype, 'dispatchEvent');
        // Parents enter first, so the row arms before the time's own handler runs.
        fireEvent.pointerEnter(container.querySelector('.msg') as HTMLElement, {
          pointerType: 'mouse',
        });
        fireEvent.pointerEnter(time, { pointerType: 'mouse' });
        fixture.detectChanges();
        await fixture.whenStable();

        const replayed = enter.mock.calls.filter(
          ([e]) =>
            e.type === 'pointerenter' &&
            (e.target as HTMLElement | null)?.tagName === 'TIME' &&
            e.target !== time,
        );
        enter.mockRestore();
        expect(replayed.length).toBeGreaterThan(0);
      });

      it('is not created for a touch pointer', async () => {
        const { container, fixture } = await renderRow({
          row: row({ timestamp: ts }),
        });
        fireEvent.pointerEnter(container.querySelector('.msg') as HTMLElement, {
          pointerType: 'touch',
        });
        fixture.detectChanges();

        expect(tooltips(fixture)).toHaveLength(0);
      });
    });

    it('keeps today’s header output for an unusable timestamp', async () => {
      const { container } = await renderRow({ row: row({ timestamp: 0 }) });
      const fmt = TestBed.inject(DateTimeFormatService);

      expect(
        container.querySelector('.msg__head .msg__time')?.textContent?.trim(),
      ).toBe(fmt.dateTime(0));
    });

    // The hover gutter on a grouped continuation is the site the issue calls out by name.
    it('applies the time preference to the continuation gutter', async () => {
      const { container, fixture } = await renderRow({
        row: row({ timestamp: AFTERNOON, showHeader: false }),
      });
      const format = TestBed.inject(DateTimeFormatService);

      format.setTimeFormat('h24');
      fixture.detectChanges();

      expect(container.querySelector('.msg__gutter')?.textContent?.trim()).toBe(
        '15:45',
      );
    });
  });

  it('raises the who-reacted request from the reaction pills', async () => {
    const { fixture, container } = await renderRow({
      row: row({
        reactions: [
          { key: '👍', count: 2, reacted: false, reactors: ['Alice', 'Bob'] },
        ],
      }),
    });
    const actions: MessageRowAction[] = [];
    fixture.componentInstance.action.subscribe((a) => actions.push(a));

    container
      .querySelector<HTMLButtonElement>('[data-testid=reactions-who]')!
      .click();

    expect(actions).toEqual([{ type: 'reactors' }]);
  });

  it('renders an authenticity shield with its reason when the message has one', async () => {
    const { container } = await renderRow({
      row: row({
        shield: {
          level: 'grey',
          reasonKey: 'timeline.shield.unsignedDevice.reason',
          explanationKey: 'timeline.shield.unsignedDevice.explanation',
        },
      }),
    });

    const shield = container.querySelector('[data-testid=msg-shield-grey]');
    expect(shield).not.toBeNull();
    expect(shield?.getAttribute('aria-label')).toBe(
      'Sent from a device its owner hasn’t verified.',
    );
    // The custom tooltip carries the wording now, so the native one must be gone —
    // two tooltips on the same icon would fight over the same hover.
    expect(shield?.getAttribute('title')).toBeNull();
    // Hover/focus is the only way in, so the icon has to be focusable.
    expect(shield?.getAttribute('tabindex')).toBe('0');
  });

  // A plaintext message in an encrypted room looks like any other row unless it carries
  // its own marker, so it needs a label a screen reader announces and a tooltip.
  it('renders the not-encrypted shield with the red warning styling, a label and a tooltip', async () => {
    const { container } = await renderRow({
      row: row({
        shield: {
          level: 'unencrypted',
          reasonKey: 'timeline.shield.unencrypted.reason',
          explanationKey: 'timeline.shield.unencrypted.explanation',
        },
      }),
    });
    const shield = container.querySelector(
      '[data-testid=msg-shield-unencrypted]',
    ) as HTMLElement;

    expect(shield).not.toBeNull();
    expect(shield.getAttribute('aria-label')).toBe('Not encrypted');
    expect(shield.classList.contains('msg__shield--red')).toBe(true);
    expect(shield.getAttribute('tabindex')).toBe('0');

    fireEvent.pointerEnter(shield, { pointerType: 'mouse' });
    const tip = await waitFor(() => {
      const found = document.body.querySelector('[data-testid=msg-shield-tip]');
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    expect(tip.textContent).toContain('Not encrypted');
    expect(tip.textContent).toContain(
      'This message was sent without end-to-end encryption.',
    );
    expect(shield.getAttribute('aria-describedby')).not.toBeNull();
  });

  // A plaintext message dated before the room turned encryption on is still marked, in the
  // quieter grey tone, and says why it is quieter.
  it('renders the dated-before-encryption shield in the grey tone, with a label and a tooltip', async () => {
    const { container } = await renderRow({
      row: row({
        shield: {
          level: 'unencrypted-history',
          reasonKey: 'timeline.shield.unencrypted.reason',
          explanationKey: 'timeline.shield.unencryptedHistory.explanation',
        },
      }),
    });
    const shield = container.querySelector(
      '[data-testid=msg-shield-unencrypted-history]',
    ) as HTMLElement;

    expect(shield).not.toBeNull();
    expect(shield.getAttribute('aria-label')).toBe('Not encrypted');
    expect(shield.classList.contains('msg__shield--red')).toBe(false);
    expect(shield.getAttribute('tabindex')).toBe('0');

    fireEvent.pointerEnter(shield, { pointerType: 'mouse' });
    const tip = await waitFor(() => {
      const found = document.body.querySelector('[data-testid=msg-shield-tip]');
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    expect(tip.textContent).toContain('Not encrypted');
    expect(tip.textContent).toContain(
      'This message is dated before the room turned on end-to-end encryption.',
    );
    expect(shield.getAttribute('aria-describedby')).not.toBeNull();
  });

  // The icon alone cannot say what is wrong; the tooltip is where the meaning lives, so
  // it has to actually open and carry BOTH halves — the finding and what it means.
  it('opens a tooltip explaining the shield on hover', async () => {
    const { container } = await renderRow({
      row: row({
        shield: {
          level: 'red',
          reasonKey: 'timeline.shield.unsignedDevice.reason',
          explanationKey: 'timeline.shield.unsignedDevice.explanation',
        },
      }),
    });
    const shield = container.querySelector(
      '[data-testid=msg-shield-red]',
    ) as HTMLElement;

    // brn >= 1.2.0 listens on pointerenter, not mouseenter, and opens only for a
    // pointerType of 'mouse' or 'pen' — see the PointerEvent polyfill in
    // test-setup.base.ts for why the pointerType has to survive the trip.
    fireEvent.pointerEnter(shield, { pointerType: 'mouse' });
    // brn opens after a 150ms show delay, into a CDK overlay outside this container.
    const tip = await waitFor(() => {
      const found = document.body.querySelector('[data-testid=msg-shield-tip]');
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });

    expect(tip.textContent).toContain('hasn’t verified');
    expect(tip.textContent).toContain('Only its owner can confirm');
    // Wired as the icon's description so a screen reader reads it on focus.
    expect(shield.getAttribute('aria-describedby')).not.toBeNull();
  });

  // Pins brain's own gate, not any device: a touch pointer must not open the tooltip.
  // On brain 1.1 a tap fired a synthesised mouseenter that opened the tooltip and no
  // matching mouseleave to close it, so touch users got one stuck open. This asserts
  // the fix stays fixed — a future bump that re-enables touch fails here rather than
  // silently regressing. The e2e suite cannot cover it: it is a single Desktop Chrome
  // project.
  it('does not open the tooltip for a touch pointer', async () => {
    const { container } = await renderRow({
      row: row({
        shield: {
          level: 'red',
          reasonKey: 'timeline.shield.unsignedDevice.reason',
          explanationKey: 'timeline.shield.unsignedDevice.explanation',
        },
      }),
    });
    const shield = container.querySelector(
      '[data-testid=msg-shield-red]',
    ) as HTMLElement;

    const tip = () =>
      document.body.querySelector('[data-testid=msg-shield-tip]');

    // Fake timers rather than a real sleep: brn opens after a 150ms delay, and a real
    // wait can only ever prove "nothing had appeared yet". A slow box that fired the
    // delay late would pass this test without ever having outlasted it — a false green
    // in the one direction a negative assertion cannot survive.
    vi.useFakeTimers();
    try {
      fireEvent.pointerEnter(shield, { pointerType: 'touch' });
      await vi.advanceTimersByTimeAsync(300);
      expect(tip()).toBeNull();

      // Defect control, and the reason the assertion above means anything. On its own,
      // "no tooltip appeared" also passes if the PointerEvent shim were dropped, if
      // [trnTooltip] were removed from the shield, or if brain stopped rendering this
      // testid — every regression it is meant to catch. Driving the SAME element through
      // the SAME plumbing with a mouse pointer must open it.
      fireEvent.pointerEnter(shield, { pointerType: 'mouse' });
      await vi.advanceTimersByTimeAsync(300);
      expect(tip()).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  // Hover is not an input method everyone has. The icon is focusable precisely so the
  // explanation is reachable by keyboard, which is only true if focus opens it too.
  it('opens the same tooltip on keyboard focus', async () => {
    const { container } = await renderRow({
      row: row({
        shield: {
          level: 'grey',
          reasonKey: 'timeline.shield.unverifiedIdentity.reason',
          explanationKey: 'timeline.shield.unverifiedIdentity.explanation',
        },
      }),
    });
    const shield = container.querySelector(
      '[data-testid=msg-shield-grey]',
    ) as HTMLElement;

    // @testing-library/user-event is not installed, so express keyboard intent by hand: a Tab
    // keydown right before focus is what makes a browser (and jsdom) report :focus-visible.
    fireEvent.keyDown(document.body, { key: 'Tab' });
    shield.focus();
    expect(document.activeElement).toBe(shield); // tabindex actually took
    fireEvent.focus(shield);

    const tip = await waitFor(() => {
      const found = document.body.querySelector('[data-testid=msg-shield-tip]');
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    expect(tip.textContent).toContain('Verify this person to be sure.');
  });

  it('maps shield severity to a distinct icon shape (colour-independent)', async () => {
    const { fixture } = await renderRow({ row: row() });
    const cmp = fixture.componentInstance;

    // Red = warning (alert), grey = caution (question) — different shapes so the two
    // are distinguishable without colour. The template binds both shields to this.
    expect(cmp.shieldIcon('red')).toBe('shield-alert');
    expect(cmp.shieldIcon('grey')).toBe('shield-question');
    expect(cmp.shieldIcon('unencrypted')).toBe('shield-alert');
    // The quieter not-encrypted mark has its own glyph, never the grey caution's.
    expect(cmp.shieldIcon('unencrypted-history')).toBe('lock-open');
    expect(cmp.shieldIcon('unencrypted-history')).not.toBe(
      cmp.shieldIcon('grey'),
    );
  });

  // The shield qualifies the whole message but shares the body grid with its content. This
  // lets one element serve both layouts.
  it.each([true, false])(
    'places one shield in the body grid (showHeader=%s)',
    async (showHeader) => {
      const { container } = await renderRow({
        row: row({
          showHeader,
          shield: {
            level: 'grey',
            reasonKey: 'timeline.shield.unsignedDevice.reason',
            explanationKey: 'timeline.shield.unsignedDevice.explanation',
          },
        }),
      });

      const shields = container.querySelectorAll('[data-testid^=msg-shield-]');
      expect(shields).toHaveLength(1);
      expect(shields[0].parentElement?.classList.contains('msg__body')).toBe(
        true,
      );
    },
  );

  // The marker is the only way into the edit history, and it has to work identically in
  // both layouts — a grouped message has no header for it to sit in.
  it.each([true, false])(
    'raises edit-history from the (edited) marker (showHeader=%s)',
    async (showHeader) => {
      const actions: MessageRowAction[] = [];
      const { container } = await render(MessageRowComponent, {
        inputs: { row: row({ showHeader, edited: true }), caps: caps() },
        on: { action: (a: MessageRowAction) => actions.push(a) },
      });

      const marker = container.querySelector(
        '[data-testid=msg-edited]',
      ) as HTMLElement;
      fireEvent.click(marker);

      expect(actions).toEqual([{ type: 'edit-history' }]);
      // The accessible name keeps the visible text (WCAG 2.5.3 Label in Name), so a
      // voice-control user can say what they see.
      expect(marker.getAttribute('aria-label')).toContain('(edited)');
    },
  );

  // ORDER, not presence. On a continuation row the marker sits BELOW the link preview; on a
  // group start it sits inside `.msg__head`. Folding the two hand-maintained copies of the
  // body into one template moved it above the preview, and every other assertion here is a
  // presence check, so the whole suite stayed green through a visible change.
  it('keeps the (edited) marker below the link preview on a continuation row', async () => {
    const { container } = await render(MessageRowComponent, {
      inputs: {
        row: row({
          showHeader: false,
          edited: true,
          previewUrl: 'https://example.com',
        }),
        caps: caps(),
      },
    });

    const content = container.querySelector('.msg__content') as HTMLElement;
    const children = Array.prototype.slice.call(content.children) as Element[];
    const preview = content.querySelector('trn-link-preview') as Element;
    const marker = content.querySelector('[data-testid=msg-edited]') as Element;

    expect(preview).not.toBeNull();
    expect(marker).not.toBeNull();
    expect(children.indexOf(preview)).toBeLessThan(children.indexOf(marker));
  });

  it('offers no marker on a message that was never edited', async () => {
    const { container } = await render(MessageRowComponent, {
      inputs: { row: row(), caps: caps() },
    });

    expect(container.querySelector('[data-testid=msg-edited]')).toBeNull();
  });

  // `edited` comes from the SDK's replacing event, which survives a redaction that
  // arrived from the server — so a deleted message can still claim to be edited, and its
  // edits do still exist. Offering the history there would undo the deletion.
  it.each([
    ['deleted', { kind: 'redacted' as const }],
    ['undecryptable', { decryptionFailed: true }],
  ])(
    'offers no marker on a %s message, even if flagged edited',
    async (_label, over) => {
      const { container } = await render(MessageRowComponent, {
        inputs: { row: row({ edited: true, ...over }), caps: caps() },
      });

      expect(container.querySelector('[data-testid=msg-edited]')).toBeNull();
    },
  );

  it('renders no shield when the message has none', async () => {
    const { container } = await renderRow({ row: row() });
    expect(container.querySelector('[data-testid^=msg-shield-]')).toBeNull();
  });

  it('shows the shield and link preview on a grouped continuation row too', async () => {
    const { container } = await renderRow({
      row: row({
        showHeader: false, // grouped continuation message
        shield: {
          level: 'red',
          reasonKey: 'timeline.shield.unsignedDevice.reason',
          explanationKey: 'timeline.shield.unsignedDevice.explanation',
        },
        previewUrl: 'https://example.com',
      }),
    });

    expect(
      container.querySelector('[data-testid=msg-shield-red]'),
    ).not.toBeNull();
    expect(container.querySelector('trn-link-preview')).not.toBeNull();
  });

  it('renders a voice message player instead of a media attachment', async () => {
    const { container } = await renderRow({
      row: row({
        kind: 'audio',
        media: {
          id: 'presented-media-voice',
          kind: 'audio',
          filename: 'Voice message',
          mimeType: 'audio/webm',
          durationMs: 3000,
          isVoice: true,
          waveform: [0, 512, 1024],
        } as unknown as PresentedMediaReference,
      }),
    });

    expect(
      container.querySelector('[data-testid=voice-message]'),
    ).not.toBeNull();
    expect(container.querySelector('trn-media-attachment')).toBeNull();
  });

  it('renders a link-preview element when the message has a previewUrl', async () => {
    const { container } = await renderRow({
      row: row({ previewUrl: 'https://example.com' }),
    });
    expect(container.querySelector('trn-link-preview')).not.toBeNull();
  });

  it('renders no link-preview element without a previewUrl', async () => {
    const { container } = await renderRow({ row: row() });
    expect(container.querySelector('trn-link-preview')).toBeNull();
  });

  it('renders a state/membership event as a compact system line (no avatar or toolbar)', async () => {
    const { container } = await renderRow({
      row: row({
        kind: 'event',
        summary: 'Alice changed the room name to "General"',
      }),
    });

    const line = container.querySelector('[data-testid=timeline-event]');
    expect(line).not.toBeNull();
    expect(line?.textContent).toContain(
      'Alice changed the room name to "General"',
    );
    // A system line carries no author header, avatar, or hover toolbar.
    expect(container.querySelector('trn-avatar')).toBeNull();
    expect(container.querySelector('trn-message-toolbar')).toBeNull();
  });

  describe('system runs', () => {
    const e1 = row({ id: '$e1', kind: 'event', summary: 'line e1' });
    const e2 = row({ id: '$e2', kind: 'event', summary: 'line e2' });
    const summaryText = 'Alice \u00b7 2 membership changes';
    const groupRow = row({
      id: 'group:$e2',
      kind: 'event',
      summary: summaryText,
      systemRun: { events: [e1, e2], summary: summaryText },
    });

    it('renders a system run as a collapsed summary toggle', async () => {
      const { getByTestId, queryByTestId } = await renderRow({ row: groupRow });
      const toggle = getByTestId('system-run-toggle');
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(toggle.textContent).toContain(summaryText);
      expect(queryByTestId('system-run-lines')).toBeNull();
    });

    it('lists each line when expanded and asks the list to toggle on click', async () => {
      const toggleRun = vi.fn();
      const { getByTestId, getAllByTestId } = await renderRow(
        { row: groupRow, runExpanded: true },
        { toggleRun },
      );
      expect(
        getByTestId('system-run-toggle').getAttribute('aria-expanded'),
      ).toBe('true');
      expect(
        getAllByTestId('system-run-line').map((li) => li.textContent?.trim()),
      ).toEqual(['line e1', 'line e2']);
      fireEvent.click(getByTestId('system-run-toggle'));
      expect(toggleRun).toHaveBeenCalledTimes(1);
    });

    it('keeps a plain system line as plain text', async () => {
      const { getByTestId, queryByTestId } = await renderRow({ row: e1 });
      expect(queryByTestId('system-run-toggle')).toBeNull();
      expect(getByTestId('timeline-event').textContent).toContain('line e1');
    });
  });

  it('renders a plain caption below a media attachment', async () => {
    const { container } = await renderRow({
      row: row({ kind: 'file', media: fileMedia(), caption: 'look at this' }),
    });

    expect(container.querySelector('trn-media-attachment')).toBeTruthy();
    expect(container.querySelector('.msg__text')?.textContent).toContain(
      'look at this',
    );
  });

  it('renders a rich (HTML) caption below a media attachment', async () => {
    const { container } = await renderRow({
      row: row({
        kind: 'file',
        media: fileMedia(),
        caption: 'look here',
        captionHtml: '<strong>look here</strong>',
      }),
    });

    const html = container.querySelector('.msg__text--html');
    expect(html?.innerHTML).toContain('<strong>look here</strong>');
  });

  it('conceals a spoiler and reveals it on click', async () => {
    // The html is what Message Presentation already ran through sanitizeMatrixHtml — the
    // mx-spoiler class (not data-mx-spoiler) is what survives Angular's [innerHTML]
    // re-sanitization and reaches the DOM.
    const { container } = await renderRow({
      row: row({
        body: 'the answer is 42',
        html: 'the answer is <span class="mx-spoiler" tabindex="0" role="button">42</span>',
      }),
    });

    const spoiler = container.querySelector<HTMLElement>('.mx-spoiler');
    expect(spoiler).toBeTruthy(); // class survived the render-leaf sanitizer
    expect(spoiler?.classList.contains('is-revealed')).toBe(false);

    spoiler!.click();
    expect(spoiler?.classList.contains('is-revealed')).toBe(true);
  });

  it('renders no caption text for an uncaptioned media message', async () => {
    const { container } = await renderRow({
      row: row({
        kind: 'file',
        media: fileMedia(),
        caption: null,
        captionHtml: null,
        readReceipts: [],
        poll: null,
      }),
    });

    expect(container.querySelector('trn-media-attachment')).toBeTruthy();
    expect(container.querySelector('.msg__text')).toBeNull();
  });

  it('leaves read receipts to the list, so one arriving cannot change the row', async () => {
    const { container } = await renderRow({
      row: row({
        readReceipts: [
          { userId: '@bob:hs', name: 'Bob', initial: 'B', avatarMxc: null },
        ],
      }),
    });
    expect(container.querySelector('[data-testid=read-receipts]')).toBeNull();
  });

  it('renders the message body without mounting the hover toolbar', async () => {
    // The toolbar is ~33 nodes and ~32 listeners; mounting it on every row made it most of a
    // long room's DOM. It exists only on the row being hovered, focused or revealed.
    const { container } = await renderRow({ row: row() });

    expect(container.querySelector('.msg')).toBeTruthy();
    expect(container.textContent).toContain('hello');
    expect(container.querySelector('trn-message-toolbar')).toBeNull();
  });

  describe('lazy toolbar and keyboard access', () => {
    const toolbar = (container: HTMLElement) =>
      container.querySelector('trn-message-toolbar');
    const msg = (container: HTMLElement) =>
      container.querySelector('.msg') as HTMLElement;
    const settle = async () => {
      TestBed.tick();
      await Promise.resolve();
      TestBed.tick();
    };
    const menuOpen = () =>
      document.querySelectorAll('[data-testid=msg-copy]').length > 0;

    afterEach(() => {
      document
        .querySelectorAll('.cdk-overlay-container')
        .forEach((el) => el.remove());
    });

    it('mounts the toolbar when the pointer enters the row', async () => {
      const { container } = await renderRow({ row: row(), caps: caps() });

      fireEvent.pointerEnter(msg(container));
      await settle();

      expect(toolbar(container)).not.toBeNull();
    });

    describe('while the timeline scrolls (#1288)', () => {
      const scrolling = async () => {
        const activity = new TimelineScrollActivity();
        activity.start();
        const rendered = await renderRow({ row: row(), caps: caps() }, {}, [
          { provide: TimelineScrollActivity, useValue: activity },
        ]);
        return { activity, container: rendered.container };
      };

      it('holds the toolbar of a row slid under the pointer until the scroll settles', async () => {
        const { activity, container } = await scrolling();

        fireEvent.pointerEnter(msg(container));
        await settle();
        expect(toolbar(container)).toBeNull();

        activity.settle();
        await settle();
        expect(toolbar(container)).not.toBeNull();
      });

      it('mounts nothing for a row the pointer left before the scroll settled', async () => {
        const { activity, container } = await scrolling();

        fireEvent.pointerEnter(msg(container));
        fireEvent.pointerLeave(msg(container));
        activity.settle();
        await settle();

        expect(toolbar(container)).toBeNull();
      });
    });

    it('unmounts the toolbar when the pointer leaves the row', async () => {
      const { container } = await renderRow({ row: row(), caps: caps() });

      fireEvent.pointerEnter(msg(container));
      await settle();
      fireEvent.pointerLeave(msg(container));
      await settle();

      expect(toolbar(container)).toBeNull();
    });

    it('mounts the toolbar when keyboard focus enters the row', async () => {
      const { container } = await renderRow({ row: row(), caps: caps() });

      // A Tab keydown makes the next focus :focus-visible, as a real Tab would.
      fireEvent.keyDown(document.body, { key: 'Tab' });
      msg(container).focus();
      await settle();

      expect(toolbar(container)).not.toBeNull();
    });

    it('keeps the toolbar while keyboard focus is inside the row after the pointer leaves', async () => {
      const { container } = await renderRow({ row: row(), caps: caps() });

      fireEvent.pointerEnter(msg(container));
      await settle();
      fireEvent.keyDown(document.body, { key: 'Tab' });
      container
        .querySelector<HTMLButtonElement>('button[aria-label="Reply"]')
        ?.focus();
      fireEvent.pointerLeave(msg(container));
      await settle();

      expect(toolbar(container)).not.toBeNull();
    });

    it('drops the toolbar of a row focused by a click once the pointer leaves (#986 K6)', async () => {
      // A click focuses the row, but mouse focus is not :focus-visible, so it must not pin
      // the bar there while another row is hovered.
      const { container, fixture } = await renderRow({
        row: row(),
        caps: caps(),
      });

      // jsdom matches :focus-visible whenever an element has focus, so the mouse case is stubbed.
      const matches = msg(container).matches.bind(msg(container));
      vi.spyOn(msg(container), 'matches').mockImplementation((selector) =>
        selector === ':focus-visible' ? false : matches(selector),
      );

      fireEvent.pointerEnter(msg(container));
      // A real click: pointerdown, then mousedown, which focuses the row.
      fireEvent.pointerDown(msg(container));
      fireEvent.mouseDown(msg(container));
      msg(container).focus();
      await settle();
      fireEvent.pointerLeave(msg(container));
      await settle();

      expect(fixture.componentInstance.toolbarActive()).toBe(false);
    });

    it('keeps the toolbar mounted and visible while quick reactions are open', async () => {
      // The quick reactions sit partly outside the row, so the pointer can leave it on the
      // way to an emoji; a mouse click doesn't pin the bar the way keyboard focus does.
      const { container } = await renderRow({ row: row(), caps: caps() });

      fireEvent.pointerEnter(msg(container));
      await settle();
      container
        .querySelector<HTMLButtonElement>('button[aria-label="Add reaction"]')!
        .click();
      fireEvent.pointerLeave(msg(container));
      await settle();

      expect(toolbar(container)).not.toBeNull();
      expect(msg(container).classList).toContain('msg--menu-open');

      container
        .querySelector<HTMLButtonElement>(
          '.toolbar__emoji:not(.toolbar__emoji--more)',
        )!
        .click();
      await settle();

      expect(msg(container).classList).not.toContain('msg--menu-open');
      expect(toolbar(container)).toBeNull();
    });

    it('forgets an open menu when its toolbar is removed with it', async () => {
      const { container, fixture } = await renderRow({
        row: row(),
        caps: caps(),
      });

      fireEvent.pointerEnter(msg(container));
      await settle();
      container
        .querySelector<HTMLButtonElement>('button[aria-label="Add reaction"]')!
        .click();
      await settle();
      expect(msg(container).classList).toContain('msg--menu-open');

      // Removed with the picker still open, as a revealed bar is by a scroll.
      fixture.componentInstance.toolbarActive.set(false);
      await settle();
      expect(toolbar(container)).toBeNull();
      expect(msg(container).classList).not.toContain('msg--menu-open');

      // The next hover mounts a bar that leaving unmounts again.
      fireEvent.pointerEnter(msg(container));
      await settle();
      fireEvent.pointerLeave(msg(container));
      await settle();
      expect(toolbar(container)).toBeNull();
    });

    it('unmounts the toolbar when focus leaves the row', async () => {
      const { container } = await renderRow({ row: row(), caps: caps() });
      const outside = document.createElement('button');
      document.body.append(outside);

      msg(container).focus();
      await settle();
      outside.focus();
      await settle();

      expect(toolbar(container)).toBeNull();
      outside.remove();
    });

    it('keeps the toolbar while its overflow menu is open, and drops it once closed', async () => {
      // The menu renders in an overlay outside the row; unmounting the toolbar would close it
      // under the user.
      const { container } = await renderRow({ row: row(), caps: caps() });

      fireEvent.pointerEnter(msg(container));
      await settle();
      container.querySelector<HTMLElement>('[data-testid=msg-more]')?.click();
      await settle();
      expect(menuOpen()).toBe(true);
      fireEvent.pointerLeave(msg(container));
      await settle();

      expect(toolbar(container)).not.toBeNull();
      expect(menuOpen()).toBe(true);

      // A click elsewhere closes the menu without returning focus to the row.
      const outside = document.createElement('div');
      document.body.append(outside);
      outside.dispatchEvent(
        new MouseEvent('pointerdown', { bubbles: true, composed: true }),
      );
      outside.click();
      await settle();
      await settle();
      outside.remove();

      expect(menuOpen()).toBe(false);
      expect(toolbar(container)).toBeNull();
    });

    it('mounts the toolbar while the row is revealed by a long press', async () => {
      vi.useFakeTimers();
      const { container } = await renderRow({ row: row(), caps: caps() });

      msg(container).dispatchEvent(
        Object.assign(
          new Event('pointerdown', { bubbles: true, cancelable: true }),
          { pointerType: 'touch', clientX: 100, clientY: 0, isPrimary: true },
        ),
      );
      vi.advanceTimersByTime(600);
      await settle();

      expect(toolbar(container)).not.toBeNull();
      vi.useRealTimers();
    });

    it('makes an action-capable message one named tab stop', async () => {
      const { container } = await renderRow({
        row: row({ body: 'lunch at noon?' }),
        caps: caps(),
      });
      const el = msg(container);

      expect(el.getAttribute('tabindex')).toBe('0');
      expect(el.getAttribute('role')).toBe('article');
      expect(el.getAttribute('aria-label')).toContain('Alice');
      expect(el.getAttribute('aria-label')).toContain('lunch at noon?');
      // No hidden toolbar buttons to tab through before the row is focused: the sender's
      // name is the header's one control (its avatar twin is out of the tab order).
      expect(
        container.querySelectorAll('button:not(.msg__author, .msg__avatar)')
          .length,
      ).toBe(0);
    });

    it.each([
      [
        'a state event',
        row({ kind: 'event', summary: 'Alice joined' }),
        caps(),
      ],
      ['a redacted message', row({ kind: 'redacted' }), caps()],
      ['a read-only row', row(), caps({ readOnly: true })],
      ['an undecryptable message', row({ decryptionFailed: true }), caps()],
    ])('does not make %s a tab stop', async (_name, r, c) => {
      const { container } = await renderRow({ row: r, caps: c });

      expect(container.querySelector('[tabindex="0"].msg')).toBeNull();
    });

    it.each([
      ['Shift+F10', { key: 'F10', shiftKey: true }],
      ['the context-menu key', { key: 'ContextMenu' }],
    ])('opens the action menu on %s from a focused row', async (_name, key) => {
      const { container } = await renderRow({ row: row(), caps: caps() });
      const el = msg(container);
      el.focus();
      await settle();

      const event = new KeyboardEvent('keydown', {
        ...key,
        bubbles: true,
        cancelable: true,
      });
      el.dispatchEvent(event);
      await settle();

      expect(event.defaultPrevented).toBe(true);
      expect(menuOpen()).toBe(true);
      // Keyboard users land in the menu, so arrows and Escape work straight away.
      expect(document.activeElement?.closest('[role=menu]')).not.toBeNull();
    });
  });

  it('shows a thread indicator and emits a thread action on click', async () => {
    const { fixture, container } = await renderRow({
      row: row(),
      threadSummary: summary({ replyCount: 3 }),
    });

    const btn = container.querySelector<HTMLElement>('.msg__thread');
    expect(btn).toBeTruthy();
    expect(btn?.textContent).toContain('3 replies');
    expect(btn?.querySelector('.msg__thread-time')).toBeTruthy();
    expect(btn?.querySelector('.msg__thread-preview')).toBeTruthy();

    // The row raises a type-only thread action; the host supplies the row id.
    let action: MessageRowAction | undefined;
    fixture.componentInstance.action.subscribe((a) => (action = a));
    btn?.click();
    expect(action).toEqual({ type: 'thread' });
  });

  it('uses the singular for a single reply', async () => {
    const { container } = await renderRow({
      row: row(),
      threadSummary: summary({ replyCount: 1 }),
    });

    expect(container.querySelector('.msg__thread')?.textContent).toContain(
      '1 reply',
    );
  });

  it('shows an unread badge on the thread indicator when the thread is unread', async () => {
    const { container } = await renderRow({
      row: row(),
      threadSummary: summary({ unreadCount: 5, highlight: true }),
    });

    const badge = container.querySelector('.msg__thread [trnBadge]');
    expect(badge).toBeTruthy();
    expect(badge?.textContent).toContain('5');
    expect(badge).toHaveAttribute('data-variant', 'danger');
    // The badge is aria-hidden; the count rides on the button label for SR users.
    expect(
      container.querySelector('.msg__thread')?.getAttribute('aria-label'),
    ).toContain('5 unread');
  });

  it('omits the unread badge when the thread is read', async () => {
    const { container } = await renderRow({
      row: row(),
      threadSummary: summary({ unreadCount: 0 }),
    });

    expect(container.querySelector('.msg__thread [trnBadge]')).toBeNull();
  });

  it('omits the thread indicator when there is no summary', async () => {
    const { container } = await renderRow({ row: row() });

    expect(container.querySelector('.msg__thread')).toBeNull();
  });

  it('hides the toolbar and retry affordance in read-only (thread) mode', async () => {
    const { container } = await renderRow({
      row: row({ status: 'failed' }),
      caps: caps({ readOnly: true }),
    });

    expect(container.querySelector('trn-message-toolbar')).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Failed to send — retry' }),
    ).toBeNull();
  });

  it('shows Waiting to send with a named Cancel and no Retry while waiting', async () => {
    const action = vi.fn();
    const { container } = await renderRow(
      { row: row({ status: 'waiting', body: 'see you soon' }) },
      { action },
    );

    expect(container.querySelector('.msg__waiting')?.textContent).toContain(
      'Waiting to send',
    );
    expect(
      screen.queryByRole('button', { name: 'Failed to send — retry' }),
    ).toBeNull();
    const cancel = container.querySelector<HTMLButtonElement>(
      '[data-testid="msg-cancel"]',
    );
    expect(cancel?.textContent?.trim()).toBe('Cancel');
    expect(cancel?.getAttribute('aria-label')).toMatch(
      /^Cancel sending, .*see you soon$/,
    );
    fireEvent.click(cancel as HTMLElement);
    expect(action).toHaveBeenCalledWith({ type: 'cancel' });
  });

  it('offers Retry, Edit and a named Delete on a failed message', async () => {
    const action = vi.fn();
    const { container } = await renderRow(
      {
        row: row({ status: 'failed', body: 'see you soon' }),
        caps: caps({ toComposer: true }),
      },
      { action },
    );

    fireEvent.click(
      screen.getByRole('button', { name: 'Failed to send — retry' }),
    );
    expect(action).toHaveBeenCalledWith({ type: 'retry' });
    const edit = container.querySelector<HTMLButtonElement>(
      '[data-testid="msg-edit-unsent"]',
    );
    expect(edit?.textContent?.trim()).toBe('Edit');
    expect(edit?.getAttribute('aria-label')).toMatch(
      /^Edit unsent message in the composer, .*see you soon$/,
    );
    fireEvent.click(edit as HTMLElement);
    expect(action).toHaveBeenCalledWith({ type: 'to-composer' });
    const remove = container.querySelector<HTMLButtonElement>(
      '[data-testid="msg-delete-unsent"]',
    );
    expect(remove?.textContent?.trim()).toBe('Delete');
    expect(remove?.getAttribute('aria-label')).toMatch(
      /^Delete unsent message and its text, .*see you soon$/,
    );
    fireEvent.click(remove as HTMLElement);
    expect(action).toHaveBeenCalledWith({ type: 'discard' });
  });

  it('offers no Edit for a failed message where the composer cannot take it back', async () => {
    const { container } = await renderRow({
      row: row({ status: 'failed' }),
    });

    expect(
      container.querySelector('[data-testid="msg-edit-unsent"]'),
    ).toBeNull();
    expect(
      container.querySelector('[data-testid="msg-delete-unsent"]'),
    ).not.toBeNull();
  });

  it('hides the waiting state in read-only mode', async () => {
    const { container } = await renderRow({
      row: row({ status: 'waiting' }),
      caps: caps({ readOnly: true }),
    });

    expect(container.querySelector('[data-testid="msg-cancel"]')).toBeNull();
  });

  const lockedHistory = (): MessageRow =>
    row({
      kind: 'unsupported',
      decryptionFailed: true,
      body: '⚠️ Unlock your encrypted messages on this device to read messages sent before you signed in',
      undecryptable: { reason: 'history-locked', deviceFixable: true },
    });

  it('offers the fix on a message this device can fix, named by its visible text', async () => {
    const action = vi.fn();
    const { container } = await renderRow(
      {
        row: lockedHistory(),
        caps: caps(),
        undecryptableFix: {
          labelKey: 'timeline.row.fix.verify',
          target: 'unlock',
        },
      },
      { action },
    );

    const button = container.querySelector<HTMLButtonElement>(
      '[data-testid="msg-utd-fix"]',
    );
    expect(button?.textContent?.trim()).toBe('Verify this device');
    expect(button?.getAttribute('aria-label')).toBeNull();
    expect(button?.type).toBe('button');
    // A link in the message's text column: no inline padding, so it lines up with the text.
    expect(button?.classList).toContain('px-0');
    fireEvent.click(button as HTMLElement);
    expect(action).toHaveBeenCalledOnce();
    expect(action).toHaveBeenCalledWith({ type: 'fix-undecryptable' });
  });

  it('shows the label trust derives, and drops the button when trust has none', async () => {
    const { container, fixture } = await renderRow({
      row: lockedHistory(),
      caps: caps(),
      undecryptableFix: {
        labelKey: 'timeline.row.fix.verify',
        target: 'unlock',
      },
    });

    fixture.componentRef.setInput('undecryptableFix', {
      labelKey: 'timeline.row.fix.recovery',
      target: 'unlock',
    });
    fixture.detectChanges();
    expect(
      container
        .querySelector('[data-testid="msg-utd-fix"]')
        ?.textContent?.trim(),
    ).toBe('Use recovery key');

    fixture.componentRef.setInput('undecryptableFix', null);
    fixture.detectChanges();
    expect(container.querySelector('[data-testid="msg-utd-fix"]')).toBeNull();
  });

  // One render per test: the shared TestBed cannot be configured a second time.
  it('offers nothing for a reason this device cannot fix', async () => {
    const { container } = await renderRow({
      row: row({
        kind: 'unsupported',
        decryptionFailed: true,
        undecryptable: { reason: 'withheld', deviceFixable: false },
      }),
      caps: caps(),
      undecryptableFix: {
        labelKey: 'timeline.row.fix.verify',
        target: 'unlock',
      },
    });

    expect(container.querySelector('[data-testid="msg-utd-fix"]')).toBeNull();
  });

  it('offers nothing in read-only mode', async () => {
    const { container } = await renderRow({
      row: lockedHistory(),
      caps: caps({ readOnly: true }),
      undecryptableFix: {
        labelKey: 'timeline.row.fix.verify',
        target: 'unlock',
      },
    });

    expect(container.querySelector('[data-testid="msg-utd-fix"]')).toBeNull();
  });

  describe('right-click and long-press', () => {
    /** The menu is rendered into a CDK overlay, so it is found on `document`, not in the row. */
    const menuOpen = () =>
      document.querySelectorAll('[data-testid=msg-copy]').length > 0;

    // `isPrimary: true` is part of the DEFAULT on purpose. Only a primary pointer arms a
    // press, so a helper that left it undefined would make every "nothing happened"
    // assertion below pass for the wrong reason — the press would never have been armed at
    // all, and the behaviour each test names would go unexercised.
    const pointer = (type: string, over: Partial<PointerEvent> = {}) =>
      Object.assign(
        new Event(type, { bubbles: true, cancelable: true }),
        { pointerType: 'touch', clientX: 0, clientY: 0, isPrimary: true },
        over,
      ) as unknown as PointerEvent;

    /** The row pins its own action bar open; the bar is not in an overlay. */
    const barRevealed = (container: HTMLElement) =>
      container.querySelector('.msg')?.classList.contains('msg--revealed') ??
      false;

    afterEach(() => {
      // The overlay outlives the fixture; leaving it attached leaks into the next test.
      document
        .querySelectorAll('.cdk-overlay-container')
        .forEach((el) => el.remove());
    });

    it('opens the message actions on right-click, instead of the browser menu', async () => {
      const { container } = await renderRow({ row: row(), caps: caps() });
      const el = container.querySelector('.msg') as HTMLElement;

      const event = new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
      });
      el.dispatchEvent(event);
      // The toolbar mounts on demand, and the menu opens once it has rendered.
      await waitFor(() => expect(menuOpen()).toBe(true));

      expect(event.defaultPrevented).toBe(true);
    });

    /** Pretend the user has highlighted text, anchored at `anchorNode`. */
    const selectText = (anchorNode: Node | null) =>
      vi.spyOn(document, 'getSelection').mockReturnValue({
        toString: () => 'some highlighted words',
        anchorNode,
      } as unknown as Selection);

    it('leaves the browser menu alone when text in this row is selected', async () => {
      // Their selection, their menu: a user who has highlighted part of a message is asking
      // for Copy, and replacing that with ours would be a downgrade.
      const { container } = await renderRow({ row: row(), caps: caps() });
      const el = container.querySelector('.msg') as HTMLElement;
      selectText(el.querySelector('.msg__text'));

      const event = new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
      });
      el.dispatchEvent(event);

      expect(event.defaultPrevented).toBe(false);
      expect(menuOpen()).toBe(false);
      vi.mocked(document.getSelection).mockRestore();
    });

    it('still offers its own actions when the selection is in a different row', async () => {
      // A selection is a statement about ONE message. Reading the document-wide selection
      // meant text highlighted anywhere in the timeline suppressed the context menu on every
      // other row until it was cleared.
      const { container } = await renderRow({ row: row(), caps: caps() });
      const el = container.querySelector('.msg') as HTMLElement;
      const elsewhere = document.createElement('p');
      elsewhere.textContent = 'a different message';
      document.body.append(elsewhere);
      selectText(elsewhere.firstChild);

      const event = new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
      });
      el.dispatchEvent(event);
      // The toolbar mounts on demand, and the menu opens once it has rendered.
      await waitFor(() => expect(menuOpen()).toBe(true));

      expect(event.defaultPrevented).toBe(true);
      vi.mocked(document.getSelection).mockRestore();
      elsewhere.remove();
    });

    it('reveals the action bar after a long press on touch', async () => {
      // NOT the overflow menu. Reply, Add reaction and Reply in thread are the bar's own
      // buttons and are not in that menu, so opening it would leave a touch user unable to
      // reach the three actions they use most.
      vi.useFakeTimers();
      const { container } = await renderRow({ row: row(), caps: caps() });
      const el = container.querySelector('.msg') as HTMLElement;

      el.dispatchEvent(pointer('pointerdown'));
      expect(barRevealed(container)).toBe(false); // not yet — a tap is not a press
      vi.advanceTimersByTime(600);
      await Promise.resolve();

      expect(barRevealed(container)).toBe(true);
      vi.useRealTimers();
    });

    // The tap that ends the press is a click on the name, which opens the user card: revealing
    // the bar as well would answer one gesture twice.
    it('leaves a long press on the sender name to the name button', async () => {
      vi.useFakeTimers();
      const { container } = await renderRow({
        row: row({ showHeader: true, senderName: 'Bob' }),
        caps: caps(),
      });

      container
        .querySelector('.msg__author')!
        .dispatchEvent(pointer('pointerdown'));
      vi.advanceTimersByTime(600);
      await Promise.resolve();

      expect(barRevealed(container)).toBe(false);
      vi.useRealTimers();
    });

    // Chrome ends a touch long press with `contextmenu`, which would open the More menu instead.
    it('opens no menu for the contextmenu that ends a touch press on the sender name', async () => {
      const { container } = await renderRow({
        row: row({ showHeader: true, senderName: 'Bob' }),
        caps: caps(),
      });
      const event = pointer('contextmenu');

      container.querySelector('.msg__author')!.dispatchEvent(event);

      expect(event.defaultPrevented).toBe(true);
      // The menu opens a render later when it opens at all, so give it the time to.
      await expect(
        waitFor(() => expect(menuOpen()).toBe(true), { timeout: 300 }),
      ).rejects.toThrow();
    });

    it('does not let a second primary pointer leak the first press', async () => {
      // A pen and a finger are BOTH primary (`isPrimary` is per pointer type), so the
      // non-primary guard does not cover this: the second `pointerdown` used to overwrite the
      // timer handle while the first timer stayed scheduled, and cancelling then cleared only
      // the one still reachable. The orphan fired 500ms later and opened the bar with nothing
      // held down. Only clearing the pending timer on the way in prevents it.
      vi.useFakeTimers();
      const { container } = await renderRow({ row: row(), caps: caps() });
      const el = container.querySelector('.msg') as HTMLElement;

      el.dispatchEvent(pointer('pointerdown'));
      el.dispatchEvent(
        pointer('pointerdown', { pointerType: 'pen', clientX: 80 }),
      );
      el.dispatchEvent(pointer('pointercancel'));
      vi.advanceTimersByTime(1000);
      await Promise.resolve();

      expect(barRevealed(container)).toBe(false);
      vi.useRealTimers();
    });

    it('lets a second finger land without restarting the press underway', async () => {
      // The distinguishing case for the non-primary guard, which the test above cannot
      // isolate because clearing the pending timer would also satisfy it. Here the first
      // press is already 400ms along; treating the second finger as a new press would reset
      // that clock and the press would never complete. A real pinch still cancels this, via
      // the `pointercancel` the browser sends when it takes the gesture over.
      vi.useFakeTimers();
      const { container } = await renderRow({ row: row(), caps: caps() });
      const el = container.querySelector('.msg') as HTMLElement;

      el.dispatchEvent(pointer('pointerdown'));
      vi.advanceTimersByTime(400);
      el.dispatchEvent(
        pointer('pointerdown', { isPrimary: false, clientX: 80 }),
      );
      vi.advanceTimersByTime(200);
      await Promise.resolve();

      expect(barRevealed(container)).toBe(true);
      vi.useRealTimers();
    });

    it.each(['pointerup', 'pointercancel', 'pointerleave'])(
      'ends the press on %s',
      async (endEvent) => {
        // Each of these is wired separately in the template, so each can be dropped
        // separately — and a press that outlives the finger opens the bar on its own.
        vi.useFakeTimers();
        const { container } = await renderRow({ row: row(), caps: caps() });
        const el = container.querySelector('.msg') as HTMLElement;

        el.dispatchEvent(pointer('pointerdown'));
        el.dispatchEvent(pointer(endEvent));
        vi.advanceTimersByTime(1000);
        await Promise.resolve();

        expect(barRevealed(container)).toBe(false);
        vi.useRealTimers();
      },
    );

    it('puts the bar away again when something outside the row is pressed', async () => {
      vi.useFakeTimers();
      const { container } = await renderRow({ row: row(), caps: caps() });
      const el = container.querySelector('.msg') as HTMLElement;

      el.dispatchEvent(pointer('pointerdown'));
      vi.advanceTimersByTime(600);
      await Promise.resolve();
      expect(barRevealed(container)).toBe(true);

      document.body.dispatchEvent(
        new Event('pointerdown', { bubbles: true, cancelable: true }),
      );
      await Promise.resolve();

      expect(barRevealed(container)).toBe(false);
      vi.useRealTimers();
    });

    it('leaves a right-click on a link to the browser', async () => {
      // "Open link in new tab" and "Save image as…" exist nowhere else, so swallowing the
      // native menu over a link or an attachment is a straight loss.
      const { container } = await renderRow({
        row: row({ html: '<a href="https://example.com">a link</a>' }),
        caps: caps(),
      });
      const link = container.querySelector('a') as HTMLElement;
      expect(link).not.toBeNull();

      const event = new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
      });
      link.dispatchEvent(event);
      await Promise.resolve();

      expect(event.defaultPrevented).toBe(false);
      expect(menuOpen()).toBe(false);
    });

    it.each([
      ['the desktop app', 'Mozilla/5.0 Electron/45.8.2', true],
      ['a browser', 'Mozilla/5.0', false],
    ])(
      'decides who answers a right-click on a player in %s',
      async (_host, userAgent, opens) => {
        const agent = vi
          .spyOn(navigator, 'userAgent', 'get')
          .mockReturnValue(userAgent);
        try {
          const { container } = await renderRow({ row: row(), caps: caps() });
          const player = document.createElement('video');
          container.querySelector('.msg')?.append(player);

          const event = new MouseEvent('contextmenu', {
            bubbles: true,
            cancelable: true,
          });
          player.dispatchEvent(event);

          expect(event.defaultPrevented).toBe(opens);
          // The toolbar mounts on demand, and the menu opens once it has rendered.
          await waitFor(() => expect(menuOpen()).toBe(opens));
        } finally {
          agent.mockRestore();
        }
      },
    );

    const DESKTOP = 'Mozilla/5.0 Electron/45.8.2';
    const BROWSER = 'Mozilla/5.0';
    const image = (naturalWidth: number): HTMLImageElement => {
      const img = document.createElement('img');
      Object.defineProperty(img, 'naturalWidth', { value: naturalWidth });
      return img;
    };
    const inLink = (img: HTMLImageElement): HTMLImageElement => {
      const link = document.createElement('a');
      link.href = 'https://example.org/';
      link.append(img);
      return img;
    };
    it.each([
      ['a loaded picture', DESKTOP, () => image(40), false],
      ['a picture with nothing to copy', DESKTOP, () => image(0), true],
      ['such a picture in a link', DESKTOP, () => inLink(image(0)), false],
      ['such a picture in a browser', BROWSER, () => image(0), false],
    ])(
      'decides who answers a right-click on %s',
      async (_what, userAgent, create, opens) => {
        const agent = vi
          .spyOn(navigator, 'userAgent', 'get')
          .mockReturnValue(userAgent);
        try {
          const { container } = await renderRow({ row: row(), caps: caps() });
          const img = create();
          container.querySelector('.msg')?.append(img.closest('a') ?? img);

          const event = new MouseEvent('contextmenu', {
            bubbles: true,
            cancelable: true,
          });
          img.dispatchEvent(event);

          expect(event.defaultPrevented).toBe(opens);
          await waitFor(() => expect(menuOpen()).toBe(opens));
        } finally {
          agent.mockRestore();
        }
      },
    );

    it('does not fire at the end of a scroll', async () => {
      // A press that travels is a flick, and a timeline is mostly flicked. Without this the
      // menu would appear every time a scroll happened to start on a message.
      vi.useFakeTimers();
      const { container } = await renderRow({ row: row(), caps: caps() });
      const el = container.querySelector('.msg') as HTMLElement;

      el.dispatchEvent(pointer('pointerdown'));
      el.dispatchEvent(pointer('pointermove', { clientY: 40 }));
      vi.advanceTimersByTime(600);
      await Promise.resolve();

      expect(barRevealed(container)).toBe(false);
      vi.useRealTimers();
    });

    it('ignores a long press from a mouse, which has a right button for this', async () => {
      vi.useFakeTimers();
      const { container } = await renderRow({ row: row(), caps: caps() });
      const el = container.querySelector('.msg') as HTMLElement;

      el.dispatchEvent(pointer('pointerdown', { pointerType: 'mouse' }));
      vi.advanceTimersByTime(600);
      await Promise.resolve();

      expect(barRevealed(container)).toBe(false);
      vi.useRealTimers();
    });
  });
  describe('message width', () => {
    it('sets the prose measure on the row from the preference', async () => {
      const measure = signal<string | null>(null);
      const { fixture } = await renderRow({ row: row() }, {}, [
        MockProvider(TimelineMessageWidthPreference, {
          measure: measure.asReadonly(),
        }),
      ]);
      const host = fixture.nativeElement as HTMLElement;
      const applied = () =>
        host.style.getPropertyValue('--trinity-measure-prose');

      expect(applied()).toBe('');

      measure.set('100ch');
      fixture.detectChanges();
      expect(applied()).toBe('100ch');

      measure.set(null);
      fixture.detectChanges();
      expect(applied()).toBe('');
    });
  });

  describe('sender click', () => {
    it('makes the sender name a button that emits senderClick with itself as anchor', async () => {
      const senderClick = vi.fn();
      const { getByRole } = await renderRow(
        { row: row({ showHeader: true, senderName: 'Bob' }) },
        { senderClick },
      );
      const name = getByRole('button', { name: 'Bob' });
      name.click();
      expect(senderClick).toHaveBeenCalledWith(name);
    });

    // The avatar is hidden from assistive tech, so focus must not come back to it when the
    // card closes: the click hands over to the name button, which is also the card's anchor.
    it('emits senderClick from the avatar, anchored to and focusing the name button', async () => {
      const senderClick = vi.fn();
      const { container, getByRole } = await renderRow(
        { row: row({ showHeader: true, senderName: 'Bob' }) },
        { senderClick },
      );
      const avatar =
        container.querySelector<HTMLElement>('button.msg__avatar')!;
      const name = getByRole('button', { name: 'Bob' });
      expect(avatar.tabIndex).toBe(-1);

      avatar.click();

      expect(senderClick).toHaveBeenCalledWith(name);
      expect(document.activeElement).toBe(name);
    });

    it('has no sender button on a continuation row', async () => {
      const { container } = await renderRow({
        row: row({ showHeader: false }),
      });
      expect(container.querySelector('.msg__author, .msg__avatar')).toBeNull();
    });
  });

  describe('sender presence', () => {
    const dot = (container: Element) =>
      container.querySelector('.msg__avatar .presence-dot');

    it.each(['online', 'unavailable'] as const)(
      'shows a %s dot on the group avatar',
      async (state) => {
        reported = state;
        const { container } = await renderRow({
          row: row({ showHeader: true }),
        });
        expect(dot(container)?.getAttribute('data-presence')).toBe(state);
        expect(peekDetails).toHaveBeenCalledWith('@a:hs');
      },
    );

    it.each(['offline', null] as const)(
      'shows no dot when presence is %s',
      async (state) => {
        reported = state;
        const { container } = await renderRow({
          row: row({ showHeader: true }),
        });
        expect(dot(container)).toBeNull();
      },
    );

    it('follows a presence change in place', async () => {
      reported = 'online';
      const { container, fixture } = await renderRow({
        row: row({ showHeader: true }),
      });
      reported = 'unavailable';
      presenceRevision.update((n) => n + 1);
      fixture.detectChanges();
      expect(dot(container)?.getAttribute('data-presence')).toBe('unavailable');
    });

    it('removes the dot when the setting is turned off', async () => {
      reported = 'online';
      const { container, fixture } = await renderRow({
        row: row({ showHeader: true }),
      });
      expect(dot(container)).not.toBeNull();
      presenceEnabled.set(false);
      fixture.detectChanges();
      expect(dot(container)).toBeNull();
    });

    // The header already names the sender, so the avatar would only repeat it; the status is
    // said once, after the name.
    it('hides the avatar from screen readers and reads the status after the name', async () => {
      reported = 'unavailable';
      const { container } = await renderRow({
        row: row({ showHeader: true }),
      });
      expect(
        container.querySelector('.msg__avatar')?.getAttribute('aria-hidden'),
      ).toBe('true');
      expect(container.querySelector('.msg__head .sr-only')?.textContent).toBe(
        ', Away',
      );
    });

    it('reads no status when there is no dot', async () => {
      const { container } = await renderRow({
        row: row({ showHeader: true }),
      });
      expect(container.querySelector('.msg__head .sr-only')).toBeNull();
    });
  });
});
