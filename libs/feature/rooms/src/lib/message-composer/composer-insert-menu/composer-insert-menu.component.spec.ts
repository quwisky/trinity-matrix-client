import { TestBed } from '@angular/core/testing';
import { render } from '@trinity/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ComposerInsertMenuComponent } from './composer-insert-menu.component';

const platform = vi.hoisted(() => ({ mobile: false }));
vi.mock('@trinity/platform-native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@trinity/platform-native')>()),
  isMobileOs: () => platform.mobile,
}));

/** Open the tray and return the items CDK rendered at the document root. */
function trayItems(): HTMLButtonElement[] {
  return [
    ...document.querySelectorAll<HTMLButtonElement>(
      '[trndropdownmenuitem][data-testid^=insert-]',
    ),
  ];
}

function sheetItems(): HTMLButtonElement[] {
  return [
    ...document.querySelectorAll<HTMLButtonElement>('[data-testid^=insert-]'),
  ].filter((item) => item.closest('trn-action-list'));
}

describe('ComposerInsertMenuComponent', () => {
  it('stays a plain attach button when there is nothing to collect in a tray', async () => {
    // The thread composer: a one-item menu is pure friction.
    const { container } = await render(ComposerInsertMenuComponent, {
      inputs: { hasMenu: false },
    });

    expect(
      container.querySelector('[data-testid=composer-insert-attach]'),
    ).not.toBeNull();
    expect(container.querySelector('[data-testid=composer-insert]')).toBeNull();
  });

  it('emits attach from the plain button', async () => {
    const { fixture, container } = await render(ComposerInsertMenuComponent, {
      inputs: { hasMenu: false },
    });
    let attached = 0;
    fixture.componentInstance.attachFile.subscribe(() => attached++);

    container
      .querySelector<HTMLElement>('[data-testid=composer-insert-attach]')
      ?.click();

    expect(attached).toBe(1);
  });

  it('blocks the plain button while editing, but not while uploading', async () => {
    const { fixture, container } = await render(ComposerInsertMenuComponent, {
      inputs: { hasMenu: false },
    });
    const button = () =>
      container.querySelector<HTMLButtonElement>(
        '[data-testid=composer-insert-attach]',
      );
    expect(button()?.disabled).toBe(false);

    fixture.componentRef.setInput('editing', true);
    fixture.detectChanges();
    expect(button()?.disabled).toBe(true);

    // Attaching during an upload is fine now: a send takes the whole staged batch, so the
    // file waits for the next press rather than colliding with the one going out.
    fixture.componentRef.setInput('editing', false);
    fixture.componentRef.setInput('uploading', true);
    fixture.detectChanges();
    expect(button()?.disabled).toBe(false);
  });

  it('offers every configured action in the tray, in order', async () => {
    const { fixture, container } = await render(ComposerInsertMenuComponent, {
      inputs: {
        hasMenu: true,
        richActions: true,
        voiceSupported: true,
      },
    });

    container
      .querySelector<HTMLElement>('[data-testid=composer-insert]')
      ?.click();
    await fixture.whenStable();

    expect(trayItems().map((el) => el.getAttribute('data-testid'))).toEqual([
      'insert-attach',
      'insert-poll',
      'insert-location',
      'insert-voice',
    ]);
  });

  it('offers Send later after the composed kinds where the homeserver can schedule', async () => {
    const sendLater = vi.fn();
    const { fixture, container } = await render(ComposerInsertMenuComponent, {
      inputs: { hasMenu: true, richActions: true, canSchedule: true },
      on: { sendLater },
    });
    const open = async () => {
      container
        .querySelector<HTMLElement>('[data-testid=composer-insert]')
        ?.click();
      await fixture.whenStable();
    };

    await open();
    const ids = trayItems().map((el) => el.getAttribute('data-testid'));
    expect(ids).toEqual([
      'insert-attach',
      'insert-poll',
      'insert-location',
      'insert-send-later',
    ]);
    const entry = trayItems()[3]!;
    expect(entry.textContent).toContain('Send later');
    entry.click();
    expect(sendLater).toHaveBeenCalledTimes(1);

    // Nothing to schedule yet: shown, but not actionable.
    fixture.componentRef.setInput('scheduleDisabled', true);
    await open();
    expect(trayItems()[3]?.disabled).toBe(true);
  });

  it('withholds the actions their configuration does not support', async () => {
    const { fixture, container } = await render(ComposerInsertMenuComponent, {
      inputs: {
        hasMenu: true,
        richActions: true,
        voiceSupported: true,
        recording: true, // already recording — no second start
      },
    });

    container
      .querySelector<HTMLElement>('[data-testid=composer-insert]')
      ?.click();
    await fixture.whenStable();

    expect(trayItems().map((el) => el.getAttribute('data-testid'))).toEqual([
      'insert-attach',
      'insert-poll',
      'insert-location',
    ]);
  });

  it('lets an upload in flight block the actions that send immediately, and only those', async () => {
    // Voice goes straight out and would collide with the upload; attaching only stages,
    // and a poll or a location has nothing to do with it. The trigger deliberately does not
    // carry the union of the items' disabled states.
    const { fixture, container } = await render(ComposerInsertMenuComponent, {
      inputs: {
        hasMenu: true,
        richActions: true,
        voiceSupported: true,
        uploading: true,
      },
    });

    const trigger = container.querySelector<HTMLButtonElement>(
      '[data-testid=composer-insert]',
    );
    expect(trigger?.disabled).toBe(false);
    trigger?.click();
    await fixture.whenStable();

    const disabled = Object.fromEntries(
      trayItems().map((el) => [el.getAttribute('data-testid'), el.disabled]),
    );
    expect(disabled).toEqual({
      'insert-attach': false,
      'insert-poll': false,
      'insert-location': false,
      'insert-voice': true,
    });
  });

  it('disables the whole tray while editing — an edit cannot become an attachment', async () => {
    const { container } = await render(ComposerInsertMenuComponent, {
      inputs: { hasMenu: true, editing: true },
    });

    expect(
      container.querySelector<HTMLButtonElement>(
        '[data-testid=composer-insert]',
      )?.disabled,
    ).toBe(true);
  });

  it('shows a spinner on the trigger while a location is resolving', async () => {
    const { container } = await render(ComposerInsertMenuComponent, {
      inputs: { hasMenu: true, locationSharing: true },
    });

    expect(container.querySelector('trn-spinner')).not.toBeNull();
  });

  it('emits the action each tray item stands for', async () => {
    const { fixture, container } = await render(ComposerInsertMenuComponent, {
      inputs: {
        hasMenu: true,
        richActions: true,
        voiceSupported: true,
      },
    });
    const fired: string[] = [];
    fixture.componentInstance.attachFile.subscribe(() => fired.push('attach'));
    fixture.componentInstance.createPoll.subscribe(() => fired.push('poll'));
    fixture.componentInstance.shareLocation.subscribe(() =>
      fired.push('location'),
    );
    fixture.componentInstance.recordVoice.subscribe(() => fired.push('voice'));

    // Choosing an item closes the tray, so each one needs its own open.
    for (const testid of [
      'insert-attach',
      'insert-poll',
      'insert-location',
      'insert-voice',
    ]) {
      container
        .querySelector<HTMLElement>('[data-testid=composer-insert]')
        ?.click();
      await fixture.whenStable();
      trayItems()
        .find((el) => el.getAttribute('data-testid') === testid)
        ?.click();
      await fixture.whenStable();
    }

    expect(fired).toEqual(['attach', 'poll', 'location', 'voice']);
  });

  it('uses the complete ordered action sheet on the iOS/Android interaction model', async () => {
    platform.mobile = true;
    const { fixture, container } = await render(ComposerInsertMenuComponent, {
      inputs: {
        contextKey: '!room:example.org',
        hasMenu: true,
        richActions: true,
        voiceSupported: true,
        uploading: true,
      },
    });

    const trigger = container.querySelector<HTMLButtonElement>(
      '[data-testid=composer-insert]',
    );
    expect(trigger?.getAttribute('aria-haspopup')).toBe('dialog');
    expect(trigger?.getAttribute('aria-expanded')).toBe('false');
    trigger?.click();
    await vi.dynamicImportSettled();
    await fixture.whenStable();

    expect(trigger?.getAttribute('aria-expanded')).toBe('true');
    expect(
      sheetItems().map((item) => item.getAttribute('data-testid')),
    ).toEqual([
      'insert-attach',
      'insert-poll',
      'insert-location',
      'insert-voice',
    ]);
    expect(
      Object.fromEntries(
        sheetItems().map((item) => [
          item.getAttribute('data-testid'),
          item.disabled,
        ]),
      ),
    ).toEqual({
      'insert-attach': false,
      'insert-poll': false,
      'insert-location': false,
      'insert-voice': true,
    });
  });

  it('ends the action sheet with Cancel, which dismisses and restores focus to +', async () => {
    platform.mobile = true;
    const { fixture, container } = await render(ComposerInsertMenuComponent, {
      inputs: { contextKey: '!room:example.org', hasMenu: true },
    });
    const trigger = container.querySelector<HTMLButtonElement>(
      '[data-testid=composer-insert]',
    )!;
    trigger.focus();
    trigger.click();
    await vi.dynamicImportSettled();
    await fixture.whenStable();

    const cancel = [
      ...document.querySelectorAll<HTMLButtonElement>('trn-action-list button'),
    ]
      .filter((b) => b.textContent?.trim() === 'Cancel')
      .at(-1);
    expect(cancel).toBeTruthy();
    cancel?.click();
    await fixture.whenStable();
    await Promise.resolve();

    expect(sheetItems()).toHaveLength(0);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);
  });

  it.each([
    ['contextKey', '!second:example.org'],
    ['hasMenu', false],
    ['editing', true],
    ['uploading', true],
    ['richActions', false],
    ['voiceSupported', false],
    ['recording', true],
    ['locationSharing', true],
  ] as const)(
    'dismisses a stale mobile sheet when %s changes',
    async (inputName, nextValue) => {
      platform.mobile = true;
      const { fixture, container } = await render(ComposerInsertMenuComponent, {
        inputs: {
          contextKey: '!first:example.org',
          hasMenu: true,
          richActions: true,
          voiceSupported: true,
        },
      });
      const trigger = container.querySelector<HTMLButtonElement>(
        '[data-testid=composer-insert]',
      );
      trigger?.click();
      await vi.dynamicImportSettled();
      await fixture.whenStable();
      expect(document.querySelector('trn-action-list')).not.toBeNull();

      fixture.componentRef.setInput(inputName, nextValue);
      fixture.detectChanges();
      await fixture.whenStable();

      expect(document.querySelector('trn-action-list')).toBeNull();
      expect(
        container
          .querySelector('[data-testid=composer-insert]')
          ?.getAttribute('aria-expanded') ?? 'false',
      ).toBe('false');
      const replacement = container.querySelector<HTMLButtonElement>(
        inputName === 'hasMenu'
          ? '[data-testid=composer-insert-attach]'
          : '[data-testid=composer-insert]',
      );
      if (replacement && !replacement.disabled) {
        await Promise.resolve();
        expect(document.activeElement).toBe(replacement);
      }
    },
  );

  it.each([
    [{ richActions: false }, [['insert-attach', false]]],
    [
      { voiceSupported: false },
      [
        ['insert-attach', false],
        ['insert-poll', false],
        ['insert-location', false],
      ],
    ],
    [
      { recording: true },
      [
        ['insert-attach', false],
        ['insert-poll', false],
        ['insert-location', false],
      ],
    ],
    [
      { uploading: true },
      [
        ['insert-attach', false],
        ['insert-poll', false],
        ['insert-location', false],
        ['insert-voice', true],
      ],
    ],
    [
      { locationSharing: true },
      [
        ['insert-attach', false],
        ['insert-poll', false],
        ['insert-location', true],
        ['insert-voice', false],
      ],
    ],
  ] as const)(
    'keeps the mobile sheet capability matrix current for %o',
    async (changedInputs, expected) => {
      platform.mobile = true;
      const { fixture, container } = await render(ComposerInsertMenuComponent, {
        inputs: {
          hasMenu: true,
          richActions: true,
          voiceSupported: true,
          ...changedInputs,
        },
      });

      container
        .querySelector<HTMLButtonElement>('[data-testid=composer-insert]')
        ?.click();
      await vi.dynamicImportSettled();
      await fixture.whenStable();
      const rows = sheetItems();
      expect(
        rows.map((row) => [row.dataset['testid'] ?? '', row.disabled]),
      ).toEqual(expected);
    },
  );

  it('restores the mobile trigger after dismissal and non-surface actions', async () => {
    platform.mobile = true;
    const { fixture, container } = await render(ComposerInsertMenuComponent, {
      inputs: { hasMenu: true, richActions: true },
    });
    const trigger = container.querySelector<HTMLButtonElement>(
      '[data-testid=composer-insert]',
    );

    trigger?.click();
    await vi.dynamicImportSettled();
    await fixture.whenStable();
    document.querySelector<HTMLButtonElement>('.cdk-overlay-backdrop')?.click();
    await fixture.whenStable();
    await Promise.resolve();
    expect(document.activeElement).toBe(trigger);

    trigger?.click();
    await vi.dynamicImportSettled();
    await fixture.whenStable();
    sheetItems()
      .find((item) => item.dataset['testid'] === 'insert-location')
      ?.click();
    await fixture.whenStable();
    await Promise.resolve();

    expect(document.activeElement).toBe(trigger);
  });

  it('does not steal focus back after an action launches another surface', async () => {
    platform.mobile = true;
    const { fixture, container } = await render(ComposerInsertMenuComponent, {
      inputs: { hasMenu: true, richActions: true },
    });
    const trigger = container.querySelector<HTMLButtonElement>(
      '[data-testid=composer-insert]',
    );
    trigger?.click();
    await vi.dynamicImportSettled();
    await fixture.whenStable();
    sheetItems()
      .find((item) => item.dataset['testid'] === 'insert-poll')
      ?.click();
    await fixture.whenStable();
    await Promise.resolve();

    expect(document.activeElement).not.toBe(trigger);
  });

  it('names the trigger for screen readers', async () => {
    const { container } = await render(ComposerInsertMenuComponent, {
      inputs: { hasMenu: true },
    });

    expect(
      container
        .querySelector('[data-testid=composer-insert]')
        ?.getAttribute('aria-label'),
    ).toBe('Add to message');
  });

  it.each(['native', 'web'] as const)(
    'offers Take photo and Record video right after Attach when capture is %s',
    async (captureMode) => {
      const { fixture, container } = await render(ComposerInsertMenuComponent, {
        inputs: { hasMenu: true, captureMode, richActions: true },
      });

      container
        .querySelector<HTMLElement>('[data-testid=composer-insert]')
        ?.click();
      await fixture.whenStable();

      expect(trayItems().map((el) => el.getAttribute('data-testid'))).toEqual([
        'insert-attach',
        'insert-take-photo',
        'insert-record-video',
        'insert-poll',
        'insert-location',
      ]);
      expect(trayItems()[1]?.textContent?.trim()).toBe('Take photo');
      expect(trayItems()[2]?.textContent?.trim()).toBe('Record video');
    },
  );

  it('offers Photos after Attach only where a photo library picker exists', async () => {
    const { fixture, container } = await render(ComposerInsertMenuComponent, {
      inputs: { hasMenu: true, photoLibrary: true },
    });
    let photos = 0;
    fixture.componentInstance.attachPhotos.subscribe(() => photos++);

    container
      .querySelector<HTMLElement>('[data-testid=composer-insert]')
      ?.click();
    await fixture.whenStable();

    expect(trayItems().map((el) => el.getAttribute('data-testid'))).toEqual([
      'insert-attach',
      'insert-photos',
    ]);
    trayItems()[1]?.click();
    expect(photos).toBe(1);
  });

  it('offers no capture where the host cannot capture', async () => {
    const { fixture, container } = await render(ComposerInsertMenuComponent, {
      inputs: { hasMenu: true, captureMode: 'none', richActions: true },
    });

    container
      .querySelector<HTMLElement>('[data-testid=composer-insert]')
      ?.click();
    await fixture.whenStable();

    expect(
      trayItems().map((el) => el.getAttribute('data-testid')),
    ).not.toContain('insert-take-photo');
  });

  it('keeps capture usable during an upload or a blocked send, because it only stages', async () => {
    const { fixture, container } = await render(ComposerInsertMenuComponent, {
      inputs: {
        hasMenu: true,
        captureMode: 'native',
        uploading: true,
        sendBlocked: true,
      },
    });

    container
      .querySelector<HTMLElement>('[data-testid=composer-insert]')
      ?.click();
    await fixture.whenStable();

    const disabled = Object.fromEntries(
      trayItems().map((el) => [el.getAttribute('data-testid'), el.disabled]),
    );
    expect(disabled['insert-take-photo']).toBe(false);
    expect(disabled['insert-record-video']).toBe(false);
  });

  it('emits takePhoto and recordVideo from their items', async () => {
    const { fixture, container } = await render(ComposerInsertMenuComponent, {
      inputs: { hasMenu: true, captureMode: 'native' },
    });
    const fired: string[] = [];
    fixture.componentInstance.takePhoto.subscribe(() => fired.push('photo'));
    fixture.componentInstance.recordVideo.subscribe(() => fired.push('video'));

    for (const testid of ['insert-take-photo', 'insert-record-video']) {
      container
        .querySelector<HTMLElement>('[data-testid=composer-insert]')
        ?.click();
      await fixture.whenStable();
      trayItems()
        .find((el) => el.getAttribute('data-testid') === testid)
        ?.click();
      await fixture.whenStable();
    }

    expect(fired).toEqual(['photo', 'video']);
  });

  afterEach(() => {
    platform.mobile = false;
    TestBed.resetTestingModule();
  });
});
