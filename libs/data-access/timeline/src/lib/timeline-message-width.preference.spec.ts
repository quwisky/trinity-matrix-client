import { TestBed } from '@angular/core/testing';
import {
  INSTALLATION_PREFERENCE_CONTEXT,
  PREFERENCE_STORAGE_ADAPTER,
  PreferenceStoreService,
  type PreferenceStorageAdapter,
} from '@trinity/runtime/preferences';
import { firstValueFrom, of } from 'rxjs';
import { describe, expect, it } from 'vitest';
import {
  MESSAGE_WIDTH_PREFERENCE,
  provideConversationAppearancePreferences,
} from './appearance-preferences';
import { TimelineMessageWidthPreference } from './timeline-message-width.preference';

function setup(stored?: unknown) {
  const adapter: PreferenceStorageAdapter = {
    read: () =>
      of(
        stored === undefined
          ? { kind: 'missing' as const }
          : { kind: 'found' as const, payload: JSON.stringify(stored) },
      ),
    write: () => of({ kind: 'completed' as const }),
  };
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      provideConversationAppearancePreferences(),
      { provide: PREFERENCE_STORAGE_ADAPTER, useValue: adapter },
    ],
  });
  return TestBed.inject(TimelineMessageWidthPreference);
}

function hydrate() {
  return firstValueFrom(
    TestBed.inject(PreferenceStoreService).hydrateDescriptors(
      INSTALLATION_PREFERENCE_CONTEXT,
      [MESSAGE_WIDTH_PREFERENCE],
    ),
  );
}

describe('MESSAGE_WIDTH_PREFERENCE', () => {
  it('is a portable installation select that defaults to standard', () => {
    expect(MESSAGE_WIDTH_PREFERENCE).toMatchObject({
      id: 'conversations.timeline.message-width',
      owner: 'conversations',
      section: 'timeline',
      order: 20,
      scope: 'installation',
      defaultValue: 'standard',
      storage: 'device-preferences',
      export: 'portable',
      editor: {
        kind: 'select',
        labelKey:
          'settings.preference.conversations.timeline.message-width.label',
        testId: 'timeline-message-width',
      },
      persistence: { key: 'trinity.timeline.message-width' },
    });
    expect(MESSAGE_WIDTH_PREFERENCE.editor).toMatchObject({
      options: [
        {
          value: 'standard',
          labelKey:
            'settings.preference.conversations.timeline.message-width.option.standard',
        },
        {
          value: 'wide',
          labelKey:
            'settings.preference.conversations.timeline.message-width.option.wide',
        },
        {
          value: 'wider',
          labelKey:
            'settings.preference.conversations.timeline.message-width.option.wider',
        },
        {
          value: 'full',
          labelKey:
            'settings.preference.conversations.timeline.message-width.option.full',
        },
      ],
    });
  });
});

describe('TimelineMessageWidthPreference', () => {
  it.each([
    ['standard', null],
    ['wide', '100ch'],
    ['wider', '125ch'],
    ['full', '100%'],
  ])('maps %s to the measure %s', async (id, measure) => {
    const preference = setup();
    await firstValueFrom(preference.set(id));
    expect(preference.value()).toBe(id);
    expect(preference.measure()).toBe(measure);
  });

  it('restores a saved width once hydrated', async () => {
    const preference = setup({ version: 1, value: 'full' });
    await hydrate();
    expect(preference.measure()).toBe('100%');
  });

  it('rejects an unknown width and keeps the standard measure', async () => {
    const preference = setup();
    const outcome = await firstValueFrom(preference.set('huge'));
    expect(outcome.kind).toBe('rejected');
    expect(preference.measure()).toBeNull();
  });

  it('shows the standard width for a stored value it does not know', async () => {
    const preference = setup({ version: 1, value: 'huge' });
    await hydrate();
    expect(preference.value()).toBe('standard');
    expect(preference.measure()).toBeNull();
  });
});
