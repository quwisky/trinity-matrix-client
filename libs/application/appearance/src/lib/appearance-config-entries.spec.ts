import { TestBed } from '@angular/core/testing';
import {
  AppConfigService,
  CONFIG_EXPORT_VERSION,
  configSchemaDrift,
  exportedKeysFor,
} from '@trinity/platform-native';
import {
  PREFERENCE_STORAGE_ADAPTER,
  type PreferenceStorageAdapter,
} from '@trinity/runtime/preferences';
import { firstValueFrom, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import {
  TimelineAvatarPresencePreference,
  TimelineMessageWidthPreference,
} from '@trinity/data-access/timeline';
import { sourceMessage } from '@trinity/runtime/i18n-testing';
import { provideAppearanceConfigEntries } from './appearance-config-entries';
import {
  APPEARANCE_PREFERENCE_DESCRIPTORS,
  AppearancePreferences,
  provideAppearancePreferences,
} from './appearance-preferences';

async function setup() {
  const stored = new Map<string, string>();
  const write = vi.fn<PreferenceStorageAdapter['write']>((request) => {
    stored.set(request.key, request.payload);
    return of({ kind: 'completed' });
  });
  const adapter: PreferenceStorageAdapter = {
    read: (request) =>
      of(
        stored.has(request.key)
          ? {
              kind: 'found' as const,
              payload: stored.get(request.key) ?? '',
            }
          : { kind: 'missing' as const },
      ),
    write,
  };
  TestBed.configureTestingModule({
    providers: [
      provideAppearancePreferences(),
      provideAppearanceConfigEntries(),
      { provide: PREFERENCE_STORAGE_ADAPTER, useValue: adapter },
    ],
  });
  const appearance = TestBed.inject(AppearancePreferences);
  await firstValueFrom(appearance.hydrate());
  return {
    appearance,
    config: TestBed.inject(AppConfigService),
    write,
  };
}

describe('Appearance config entries', () => {
  it('holds each description as the message the settings editor shows', async () => {
    // The editor translates by path; English lives on the entry too, for the JSON Schema.
    for (const { path, description } of (await setup()).config.entries) {
      expect(
        sourceMessage('settings', `config.settings.${path}.description`),
        path,
      ).toBe(description);
    }
  });

  it('derives ten portable paths, keys, choices, and defaults from descriptors', async () => {
    const { config } = await setup();
    const descriptorKeys = APPEARANCE_PREFERENCE_DESCRIPTORS.map(
      ({ persistence }) => persistence.key,
    ).sort();

    expect(config.entries.map(({ path }) => path)).toEqual([
      'appearance.codeLinePresentation',
      'appearance.codeSize',
      'appearance.density',
      'appearance.mode',
      'appearance.roomList',
      'appearance.textSize',
      'appearance.theme',
      'appearance.trueBlack',
      'timeline.avatarPresence',
      'timeline.messageWidth',
    ]);
    expect(config.entries.map(({ key }) => key).sort()).toEqual(descriptorKeys);
    expect(configSchemaDrift(config.entries)).toEqual([]);
    expect(
      [
        ...exportedKeysFor('application/appearance'),
        ...exportedKeysFor('data-access/timeline'),
      ].sort(),
    ).toEqual(descriptorKeys);
  });

  it('exports and imports current Appearance names without legacy vocabulary', async () => {
    const { appearance, config, write } = await setup();

    expect(config.settings()).toEqual({
      appearance: {
        codeLinePresentation: 'auto',
        codeSize: 'default',
        density: 'cosy',
        mode: 'system',
        roomList: 'rich',
        textSize: 'default',
        theme: 'trinity',
        trueBlack: false,
      },
      timeline: { avatarPresence: true, messageWidth: 'standard' },
    });
    expect(config.exportJson()).not.toContain('palette');
    expect(config.exportJson()).not.toContain('textScale');
    expect(config.exportJson()).not.toContain('codeScale');
    expect(config.export().version).toBe(CONFIG_EXPORT_VERSION);

    const plan = config.validate({
      version: CONFIG_EXPORT_VERSION,
      settings: {
        appearance: {
          mode: 'dark',
          theme: 'amethyst',
          textSize: 'large',
          density: 'compact',
          roomList: 'compact',
          codeSize: 'larger',
          codeLinePresentation: 'always',
          trueBlack: true,
        },
        timeline: { avatarPresence: false, messageWidth: 'full' },
      },
    });
    if (!plan.ok) {
      throw new Error(plan.problems.join(' / '));
    }
    await firstValueFrom(config.apply(plan));

    expect(appearance.value()).toEqual({
      mode: 'dark',
      theme: 'amethyst',
      textSize: 'large',
      density: 'compact',
      roomList: 'compact',
      codeSize: 'larger',
      codeLinePresentation: 'always',
      trueBlack: true,
    });
    expect(TestBed.inject(TimelineAvatarPresencePreference).enabled()).toBe(
      false,
    );
    expect(TestBed.inject(TimelineMessageWidthPreference).value()).toBe('full');
    expect(write.mock.calls.map(([request]) => request.key).sort()).toEqual(
      APPEARANCE_PREFERENCE_DESCRIPTORS.map(
        ({ persistence }) => persistence.key,
      ).sort(),
    );
    expect(write.mock.calls.map(([request]) => request.key)).not.toContain(
      'trinity.palette',
    );
  });

  it('migrates all six version 1 Theme paths into current Appearance entries', async () => {
    const { appearance, config } = await setup();

    const plan = config.validate({
      version: 1,
      settings: {
        theme: {
          mode: 'dark',
          palette: 'amethyst',
          textScale: 'large',
          density: 'compact',
          codeScale: 'larger',
          codeLineNumbers: 'always',
        },
      },
    });

    expect(plan.ok).toBe(true);
    expect(plan.warnings).toEqual([
      'Appearance settings from portable format version 1 were migrated to their current paths.',
    ]);
    expect(plan.ok && plan.changes.map(({ path }) => path)).toEqual([
      'appearance.codeLinePresentation',
      'appearance.codeSize',
      'appearance.density',
      'appearance.mode',
      'appearance.textSize',
      'appearance.theme',
    ]);
    if (!plan.ok) {
      throw new Error(plan.problems.join(' / '));
    }
    await firstValueFrom(config.apply(plan));
    expect(appearance.value()).toEqual({
      mode: 'dark',
      theme: 'amethyst',
      textSize: 'large',
      density: 'compact',
      roomList: 'rich',
      codeSize: 'larger',
      codeLinePresentation: 'always',
      trueBlack: false,
    });
  });

  it.each([
    ['classic', {}, false],
    ['midnight', {}, true],
    ['onyx', {}, true],
    ['midnight', { trueBlack: false }, false],
    ['classic', { trueBlack: true }, true],
  ] as const)(
    'imports a retired %s theme as Graphite, with true black %j giving %s',
    async (theme, extra, trueBlack) => {
      const { appearance, config } = await setup();

      const plan = config.validate({
        version: CONFIG_EXPORT_VERSION,
        settings: { appearance: { theme, ...extra } },
      });
      if (!plan.ok) {
        throw new Error(plan.problems.join(' / '));
      }
      await firstValueFrom(config.apply(plan));

      expect(appearance.value()).toEqual(
        expect.objectContaining({ theme: 'trinity', trueBlack }),
      );
    },
  );

  it('imports a version 1 Midnight palette as Graphite with true black', async () => {
    const { config } = await setup();

    const plan = config.validate({
      version: 1,
      settings: { theme: { palette: 'midnight' } },
    });

    expect(plan.ok && plan.changes).toEqual([
      { path: 'appearance.trueBlack', from: false, to: true },
    ]);
  });

  it('uses descriptor validation for imported values', async () => {
    const { config } = await setup();

    const plan = config.validate({
      version: CONFIG_EXPORT_VERSION,
      settings: { appearance: { theme: 'removed-theme' } },
    });

    expect(plan.ok).toBe(false);
    expect(plan.ok === false && plan.problems).toEqual([
      "appearance.theme: 'removed-theme' is not a supported theme (expected trinity or amethyst)",
    ]);
  });

  it('imports a message width and rejects an unknown one', async () => {
    const { config } = await setup();

    const wide = config.validate({
      version: CONFIG_EXPORT_VERSION,
      settings: { timeline: { messageWidth: 'wide' } },
    });
    expect(wide.ok && wide.changes).toEqual([
      { path: 'timeline.messageWidth', from: 'standard', to: 'wide' },
    ]);
    if (!wide.ok) {
      throw new Error(wide.problems.join(' / '));
    }
    await firstValueFrom(config.apply(wide));
    expect(TestBed.inject(TimelineMessageWidthPreference).value()).toBe('wide');

    const huge = config.validate({
      version: CONFIG_EXPORT_VERSION,
      settings: { timeline: { messageWidth: 'huge' } },
    });
    expect(huge.ok === false && huge.problems).toEqual([
      "timeline.messageWidth: 'huge' is not a supported message width (expected standard, wide, wider or full)",
    ]);
  });

  it('rejects a true black value that is not a boolean', async () => {
    const { config } = await setup();

    const plan = config.validate({
      version: CONFIG_EXPORT_VERSION,
      settings: { appearance: { trueBlack: 'yes' } },
    });

    expect(plan.ok).toBe(false);
    expect(plan.ok === false && plan.problems).toEqual([
      "appearance.trueBlack: 'yes' is not true or false",
    ]);
  });
});
