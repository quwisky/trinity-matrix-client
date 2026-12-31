import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Preferences } from '@capacitor/preferences';
import { LocaleService } from '@trinity/runtime/i18n';
import {
  definePreference,
  type PreferenceDescriptor,
} from '@trinity/runtime/preferences';
import { firstValueFrom, of, throwError, type Observable } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppConfigService } from './app-config.service';
import {
  CONFIG_EXPORT_VERSION,
  CONFIG_RESET_OBSERVATION_BUDGET_MS,
  provideConfigEntries,
  type ConfigDocument,
  type ConfigEntry,
  type ConfigSettings,
  type ConfigValue,
} from './config-entry';
import { exportedKeysFor } from './config-schema';
import { DraftStoreService } from './draft-store.service';
import { providePlatformConfigEntries } from './platform-config-entries';
import {
  PrivacySettingsService,
  providePrivacyPreferenceSet,
  type PrivacyPreferenceSet,
} from './privacy-settings.service';
import { provideCapacitorPreferenceStorage } from './preferences/capacitor-preference-storage.adapter';
import { KeyboardShortcutsService } from './shortcuts/keyboard-shortcuts.service';
import {
  DEFAULT_SIDEBAR_WIDTH,
  ShellLayoutService,
} from './shell-layout.service';

vi.mock('@capacitor/preferences', () => ({
  Preferences: { get: vi.fn(), set: vi.fn(), remove: vi.fn() },
}));

const set = vi.mocked(Preferences.set);

const STUB_LOCALE = {
  formatLocales: signal(undefined),
  choice: signal('system'),
};

function testPrivacyPreference(
  id: string,
  key: string,
  defaultValue: boolean,
): PreferenceDescriptor<boolean> {
  return definePreference({
    id,
    owner: 'conversations',
    section: 'privacy',
    order: 0,
    scope: 'installation',
    defaultValue,
    sensitivity: 'private',
    storage: 'device-preferences',
    export: 'portable',
    editor: { kind: 'none' },
    persistence: {
      key,
      migration: {
        currentVersion: 1,
        migrate: (stored) =>
          typeof stored.value === 'boolean'
            ? { kind: 'accepted', value: stored.value }
            : {
                kind: 'rejected',
                diagnostic: { code: 'invalid-test-boolean' },
              },
      },
    },
    validate: (value) =>
      typeof value === 'boolean'
        ? { kind: 'accepted', value }
        : {
            kind: 'rejected',
            diagnostic: { code: 'invalid-test-boolean' },
          },
  });
}

/** A stand-in for the search-memory select: hydrated with the set, read elsewhere. */
const TEST_SEARCH_MEMORY = definePreference({
  id: 'conversations.test.search-memory',
  owner: 'conversations',
  section: 'privacy',
  order: 0,
  scope: 'installation',
  defaultValue: 'room-open',
  sensitivity: 'private',
  storage: 'device-preferences',
  export: 'excluded',
  editor: { kind: 'none' },
  persistence: {
    key: 'trinity.privacy.search-memory',
    migration: {
      currentVersion: 1,
      migrate: () => ({ kind: 'accepted', value: 'room-open' }),
    },
  },
  validate: (value) =>
    value === 'room-open' || value === 'session'
      ? { kind: 'accepted', value }
      : { kind: 'rejected', diagnostic: { code: 'invalid-test-mode' } },
} satisfies PreferenceDescriptor<'room-open' | 'session'>);

const TEST_PRIVACY_PREFERENCES: PrivacyPreferenceSet = {
  sendReadReceipts: testPrivacyPreference(
    'conversations.test.send-read-receipts',
    'trinity.privacy.send-read-receipts',
    true,
  ),
  linkPreviews: testPrivacyPreference(
    'conversations.test.link-previews',
    'trinity.privacy.link-previews',
    true,
  ),
  linkPreviewsInEncrypted: testPrivacyPreference(
    'conversations.test.link-previews-encrypted',
    'trinity.privacy.link-previews-encrypted',
    false,
  ),
  saveCapturesToGallery: testPrivacyPreference(
    'conversations.test.save-captures-to-gallery',
    'trinity.privacy.save-captures-to-gallery',
    false,
  ),
  keepPhotoMetadata: testPrivacyPreference(
    'conversations.test.keep-photo-metadata',
    'trinity.privacy.keep-photo-metadata',
    false,
  ),
  searchMemory: TEST_SEARCH_MEMORY,
};

/** The app's wiring: the platform entries registered, as `main.ts` does it. */
function setup(): AppConfigService {
  TestBed.configureTestingModule({
    providers: [
      { provide: LocaleService, useValue: STUB_LOCALE },
      providePlatformConfigEntries(),
      provideCapacitorPreferenceStorage(),
      providePrivacyPreferenceSet(TEST_PRIVACY_PREFERENCES),
    ],
  });
  return TestBed.inject(AppConfigService);
}

function isRecord(
  value: ConfigValue,
): value is { readonly [key: string]: ConfigValue } {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Walk the exported settings tree to one dotted path. */
function at(settings: ConfigSettings, path: string): ConfigValue {
  let node: ConfigValue = settings;
  for (const segment of path.split('.')) {
    if (!isRecord(node)) {
      return null;
    }
    node = node[segment];
  }
  return node;
}

/** A registry built from hand-written entries, one group per contributing library. */
function setupWith(
  ...groups: readonly (readonly ConfigEntry[])[]
): AppConfigService {
  TestBed.configureTestingModule({
    providers: [
      { provide: LocaleService, useValue: STUB_LOCALE },
      ...groups.map((group) => provideConfigEntries(() => group)),
    ],
  });
  return TestBed.inject(AppConfigService);
}

/**
 * The smallest entry that reads and resets something.
 *
 * `description`, `type`, `write` and `validate` are required of every entry, so they are
 * here — inert, and all four agreeing on a setting whose value is always `null`. The tests
 * below are about the registry's shape (duplicate paths, overlapping paths, a slow reset), so
 * nothing reads or calls them; an override supplies a real one where it matters.
 */
function entry(
  path: string,
  overrides: Partial<ConfigEntry> = {},
): ConfigEntry {
  return {
    path,
    key: `trinity.${path}`,
    description: `The ${path} setting.`,
    type: 'null',
    read: () => null,
    reset: () => undefined,
    write: () => undefined,
    validate: (value) =>
      value === null
        ? { ok: true, value: null }
        : { ok: false, problem: 'takes no value' },
    ...overrides,
  };
}

/**
 * Let every already-resolvable promise settle. A macrotask, not `await Promise.resolve()`:
 * one microtask does not reach the end of the subscribe → complete → `then` chain, so the
 * shorter wait would make the assertions below pass against a reset that never awaited.
 */
function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** Run a cold action to completion. */
function run(action: Observable<unknown>) {
  return new Promise<void>((resolve, reject) =>
    action.subscribe({ complete: resolve, error: reject }),
  );
}

/** A document carrying exactly the given settings, in the committed envelope. */
function documentOf(
  settings: unknown,
  version = CONFIG_EXPORT_VERSION,
): unknown {
  return { version, exportedAt: new Date().toISOString(), settings };
}

/** Check a document and apply it, failing loudly if it was not accepted. */
async function applyDocument(
  config: AppConfigService,
  document: unknown,
): Promise<void> {
  const plan = config.validate(document);
  if (!plan.ok) {
    throw new Error(`rejected: ${plan.problems.join(' / ')}`);
  }
  await run(config.apply(plan));
}

describe('AppConfigService', () => {
  beforeEach(() => {
    vi.mocked(Preferences.get).mockReset().mockResolvedValue({ value: null });
    set.mockReset().mockResolvedValue(undefined);
    vi.mocked(Preferences.remove).mockReset().mockResolvedValue(undefined);
  });

  afterEach(() => vi.useRealTimers());

  describe('the registry', () => {
    it('is empty, not broken, with no app wiring', () => {
      const config = TestBed.configureTestingModule({}).inject(
        AppConfigService,
      );

      expect(config.entries).toEqual([]);
      expect(config.export().settings).toEqual({});
    });

    it('registers an entry for every key the ledger says this lib exports', () => {
      const keys = new Set(setup().entries.map((entry) => entry.key));

      expect([...keys].sort()).toEqual(
        [...exportedKeysFor('platform-native')].sort(),
      );
    });

    it('gives each setting its own path, sorted so two exports diff cleanly', () => {
      const paths = setup().entries.map(({ path }) => path);

      expect(new Set(paths).size).toBe(paths.length);
      expect(paths).toEqual([...paths].sort());
    });

    it('refuses a registry where one path is a prefix of another', () => {
      // The collision that silently drops a setting: sorted, the string leaf is written
      // first and the branch built for the longer path overwrites it. Across two libs, so
      // no per-library uniqueness check could have caught it.
      expect(() =>
        setupWith([entry('push.gateway')], [entry('push.gateway.url')]),
      ).toThrow(/'push\.gateway' is a prefix of 'push\.gateway\.url'/u);
    });

    it('refuses two entries claiming the same path', () => {
      expect(() =>
        setupWith([entry('theme.palette')], [entry('theme.palette')]),
      ).toThrow(/claim the path 'theme\.palette'/u);
    });

    it('orders keys by code point rather than by the device locale', () => {
      // `localeCompare` sorts these the other way round in an en locale, and differently
      // again under another ICU version — key order in a committed document must not
      // depend on the machine that wrote it.
      const config = setupWith([
        entry('theme.palette'),
        entry('theme.Palette'),
      ]);

      expect(config.entries.map(({ path }) => path)).toEqual([
        'theme.Palette',
        'theme.palette',
      ]);
    });
  });

  describe('export', () => {
    it('nests the values under their owner rather than dumping raw keys', () => {
      const config = setup();
      TestBed.inject(ShellLayoutService).setSidebarWidth(420);

      const { settings } = config.export();

      expect(at(settings, 'shell.sidebarWidth')).toBe(420);
      expect(at(settings, 'privacy.sendReadReceipts')).toBe(true);
      expect(at(settings, 'privacy.keepPhotoMetadata')).toBe(false);
      expect(at(settings, 'flags.deferMediaWhileScrolling')).toBe(false);
      expect(at(settings, 'flags.flingPlaceholders')).toBe(false);
      expect(at(settings, 'flags.slidingSync')).toBe(false);
      expect(at(settings, 'flags.richTextComposer')).toBe(false);
      expect(at(settings, 'flags.serverAdmin')).toBe(false);
      // The stored key must not leak into the document — the path IS the format.
      expect(JSON.stringify(settings)).not.toContain(
        'trinity.shell.sidebar-width',
      );
    });

    it('wraps the settings in a versioned, timestamped envelope', () => {
      const document = setup().export();

      expect(document.version).toBe(CONFIG_EXPORT_VERSION);
      expect(new Date(document.exportedAt).toISOString()).toBe(
        document.exportedAt,
      );
      expect(Object.keys(document)).toEqual([
        'version',
        'exportedAt',
        'settings',
      ]);
    });

    it('pretty-prints to JSON that parses back to the same settings', () => {
      const config = setup();

      const parsed = JSON.parse(config.exportJson()) as ConfigDocument;

      expect(config.exportJson()).toContain(
        `\n  "version": ${CONFIG_EXPORT_VERSION}`,
      );
      expect(parsed.settings).toEqual(config.settings());
    });

    it('tracks the live services rather than a snapshot taken at startup', async () => {
      const config = setup();
      const privacy = TestBed.inject(PrivacySettingsService);
      expect(at(config.settings(), 'privacy.linkPreviews')).toBe(true);

      await firstValueFrom(privacy.setLinkPreviews(false));

      expect(at(config.settings(), 'privacy.linkPreviews')).toBe(false);
    });

    it('carries only the shortcuts the user actually rebound', () => {
      const config = setup();
      const shortcuts = TestBed.inject(KeyboardShortcutsService);
      expect(at(config.settings(), 'shortcuts.overrides')).toEqual({});

      shortcuts.rebind('switcher.open', {
        accel: true,
        alt: false,
        shift: false,
        key: 'j',
      });

      expect(at(config.settings(), 'shortcuts.overrides')).toEqual({
        'switcher.open': { accel: true, alt: false, shift: false, key: 'j' },
      });
    });

    it('leaves unsent drafts out of a document meant to be shared', () => {
      const config = setup();
      TestBed.inject(DraftStoreService).set('!room:hs', 'half-typed secret');

      expect(config.exportJson()).not.toContain('half-typed secret');
      expect(config.exportJson()).not.toContain('drafts');
    });
  });

  describe('validate', () => {
    it("accepts the app's own export unchanged, with nothing to do", () => {
      const config = setup();
      TestBed.inject(ShellLayoutService).setSidebarWidth(420);

      const plan = config.validate(config.export());

      expect(plan.ok).toBe(true);
      expect(plan.ok && plan.changes).toEqual([]);
      expect(plan.warnings).toEqual([]);
    });

    it('names the settings that would move, and where to', () => {
      const config = setup();

      const plan = config.validate(
        documentOf({
          privacy: { linkPreviews: false },
          shell: { rightPanelWidth: 640, sidebarWidth: 420 },
        }),
      );

      expect(plan.ok && plan.changes).toEqual([
        { path: 'privacy.linkPreviews', from: true, to: false },
        { path: 'shell.rightPanelWidth', from: 360, to: 640 },
        { path: 'shell.sidebarWidth', from: 352, to: 420 },
      ]);
    });

    it('rejects the whole document for one bad value, naming its path', () => {
      const config = setup();

      const plan = config.validate(
        documentOf({
          privacy: { linkPreviews: false },
          shell: { sidebarWidth: 'narrow' },
        }),
      );

      expect(plan.ok).toBe(false);
      expect(plan.ok === false && plan.problems).toEqual([
        "shell.sidebarWidth: 'narrow' is not a width between 200 and 560 pixels",
      ]);
    });

    it('rejects a value of the wrong type where a switch is expected', () => {
      const plan = setup().validate(
        documentOf({ privacy: { linkPreviews: 'false' } }),
      );

      expect(plan.ok === false && plan.problems).toEqual([
        "privacy.linkPreviews: 'false' is not true or false",
      ]);
    });

    it('warns about a path it does not know instead of blocking the rest', () => {
      const config = setup();

      const plan = config.validate(
        documentOf({
          privacy: { linkPreviews: false },
          theme: { shadows: 'soft' },
          matrix: { accounts: ['@someone:hs'] },
        }),
      );

      expect(plan.ok).toBe(true);
      expect(plan.warnings).toEqual([
        'theme.shadows is not a setting this version of Trinity Chat has, so it will not be applied.',
        'matrix.accounts is not a setting this version of Trinity Chat has, so it will not be applied.',
      ]);
      expect(plan.ok && plan.changes.map((change) => change.path)).toEqual([
        'privacy.linkPreviews',
      ]);
    });

    it('warns about a document from a newer build rather than refusing it', () => {
      const plan = setup().validate(
        documentOf(
          { privacy: { linkPreviews: false } },
          CONFIG_EXPORT_VERSION + 1,
        ),
      );

      expect(plan.ok).toBe(true);
      expect(plan.warnings[0]).toContain(
        `format version ${CONFIG_EXPORT_VERSION + 1}`,
      );
    });

    it('rejects anything that is not the committed envelope', () => {
      const config = setup();

      for (const notADocument of [
        { theme: { palette: 'amethyst' } },
        { version: 1 },
        { version: '1', settings: {} },
        'nonsense',
      ]) {
        expect(config.validate(notADocument).ok).toBe(false);
      }
    });

    it('reports a syntax error in the pasted text as an ordinary rejection', () => {
      const plan = setup().validateJson('{ "version": 1, ');

      expect(plan.ok).toBe(false);
      expect(plan.ok === false && plan.problems[0]).toContain('not valid JSON');
    });

    it('does not let a retired qwky.eu schema id block an import', () => {
      // export() never writes `$id`, so this pins that an unknown top-level key, such as
      // an old `$id` pasted in from a hand-written file, does not reject the config.
      const config = setup();
      const exported = config.export();
      const withOldId = {
        ...exported,
        $id: 'https://qwky.eu/trinity/config-v3.schema.json',
      };

      expect(config.validate(withOldId).ok).toBe(true);
      expect(config.validate(withOldId)).toEqual(config.validate(exported));
    });

    it('refuses a malformed shortcut binding rather than letting it reach resolve', () => {
      const config = setup();
      const shortcuts = TestBed.inject(KeyboardShortcutsService);

      const plan = config.validate(
        documentOf({
          shortcuts: { overrides: { 'switcher.open': { accel: 'yes' } } },
        }),
      );

      expect(plan.ok).toBe(false);
      expect(plan.ok === false && plan.problems[0]).toContain(
        "shortcuts.overrides: the binding for 'switcher.open'",
      );
      expect(shortcuts.list().every((shortcut) => shortcut.isDefault)).toBe(
        true,
      );
      expect(set.mock.calls.map(([options]) => options.key)).not.toContain(
        'trinity.shortcuts.overrides',
      );
    });
  });

  describe('apply', () => {
    it('does nothing until it is subscribed', () => {
      const config = setup();
      const shell = TestBed.inject(ShellLayoutService);
      const plan = config.validate(
        documentOf({ shell: { sidebarWidth: 420 } }),
      );

      if (plan.ok) {
        config.apply(plan);
      }

      expect(shell.sidebarWidth()).toBe(DEFAULT_SIDEBAR_WIDTH);
    });

    it('moves the running app, through the owning services', async () => {
      const config = setup();
      const shell = TestBed.inject(ShellLayoutService);
      const privacy = TestBed.inject(PrivacySettingsService);

      await applyDocument(
        config,
        documentOf({
          privacy: { sendReadReceipts: false },
          shell: { sidebarWidth: 420 },
        }),
      );

      expect(shell.sidebarWidth()).toBe(420);
      expect(privacy.sendReadReceipts()).toBe(false);
      // Through the setter, so storage agrees with the signal without a reload.
      expect(set).toHaveBeenCalledWith({
        key: 'trinity.shell.sidebar-width',
        value: '420',
      });
    });

    it('round-trips: applying an export leaves the document identical', async () => {
      const config = setup();
      TestBed.inject(ShellLayoutService).setSidebarWidth(420);
      TestBed.inject(KeyboardShortcutsService).rebind('switcher.open', {
        accel: true,
        alt: false,
        shift: false,
        key: 'j',
      });
      const before = config.settings();

      await applyDocument(config, { ...config.export() });

      expect(config.settings()).toEqual(before);
    });

    it('writes only the settings that differ', async () => {
      const config = setup();
      TestBed.inject(ShellLayoutService).setSidebarWidth(420);
      set.mockClear();

      await applyDocument(config, documentOf({ shell: { sidebarWidth: 420 } }));

      expect(set).not.toHaveBeenCalled();
    });

    it('applies the shortcut bindings the document carries', async () => {
      const config = setup();
      const shortcuts = TestBed.inject(KeyboardShortcutsService);

      await applyDocument(
        config,
        documentOf({
          shortcuts: {
            overrides: {
              'format.bold': { accel: true, alt: false, shift: true, key: 'b' },
            },
          },
        }),
      );

      expect(shortcuts.binding('format.bold')).toEqual({
        accel: true,
        alt: false,
        shift: true,
        key: 'b',
      });
    });

    it('never touches a key the document does not carry', async () => {
      const config = setup();
      const drafts = TestBed.inject(DraftStoreService);
      drafts.set('!room:hs', 'half-typed secret');
      set.mockClear();

      await applyDocument(config, documentOf({ shell: { sidebarWidth: 420 } }));

      expect(set.mock.calls.map(([options]) => options.key)).toEqual([
        'trinity.shell.sidebar-width',
      ]);
      expect(drafts.get('!room:hs')).toBe('half-typed secret');
    });
  });

  describe('reset to defaults', () => {
    it('does nothing until it is subscribed', () => {
      const config = setup();
      const shell = TestBed.inject(ShellLayoutService);
      shell.setSidebarWidth(420);

      config.resetToDefaults();

      expect(shell.sidebarWidth()).toBe(420);
    });

    it('restores every exported setting through its owning service', async () => {
      const config = setup();
      const shell = TestBed.inject(ShellLayoutService);
      const privacy = TestBed.inject(PrivacySettingsService);
      shell.setSidebarWidth(420);
      await firstValueFrom(privacy.setSendReadReceipts(false));

      await run(config.resetToDefaults());

      expect(shell.sidebarWidth()).toBe(DEFAULT_SIDEBAR_WIDTH);
      expect(privacy.sendReadReceipts()).toBe(true);
      // Through the setter, so storage agrees with the signal without a reload.
      expect(set).toHaveBeenCalledWith({
        key: 'trinity.shell.sidebar-width',
        value: String(DEFAULT_SIDEBAR_WIDTH),
      });
    });

    it('never touches a key it does not export', async () => {
      const config = setup();
      const drafts = TestBed.inject(DraftStoreService);
      drafts.set('!room:hs', 'half-typed secret');
      set.mockClear();

      await run(config.resetToDefaults());

      const written = set.mock.calls.map(([options]) => options.key);
      for (const excluded of [
        'matrix.accounts',
        'trinity.composer.drafts',
        'trinity.accounts.mixed',
        'trinity.push.applied-app-id',
        'trinity.spaces.order.default.@alice:example.org',
        'trinity.spaces.order.overrides.@alice:example.org',
      ]) {
        expect(written).not.toContain(excluded);
      }
      expect(drafts.get('!room:hs')).toBe('half-typed secret');
    });

    it('completes only once every asynchronous reset has settled', async () => {
      // What a caller is entitled to assume: when this completes, nothing is still being
      // undone. The Advanced section closes its confirmation and re-reads the document on
      // completion, and PR 2's import runs after a reset — both would read a half-reset app
      // if completion raced the slowest setter.
      let settle!: () => void;
      const pending = new Promise<void>((resolve) => (settle = resolve));
      const slow = vi.fn(async () => await pending);
      const config = setupWith([entry('slow.setting', { reset: slow })]);
      let completed = false;

      const reset = run(config.resetToDefaults()).then(() => {
        completed = true;
      });
      await flush();

      expect(slow).toHaveBeenCalled();
      expect(completed).toBe(false);

      settle();
      await reset;

      expect(completed).toBe(true);
    });

    it('preserves exact successful entries when a sibling reset fails', async () => {
      const first = vi.fn(() => of({ kind: 'completed' as const }));
      const second = vi.fn(() =>
        throwError(() => new Error('access_token=do-not-export')),
      );
      const third = vi.fn(() => undefined);
      const config = setupWith([
        entry('appearance.theme', { reset: first }),
        entry('privacy.linkPreviews', { reset: second }),
        entry('timeline.membership', { reset: third }),
      ]);

      const outcome = await firstValueFrom(config.resetToDefaults());

      expect(outcome).toEqual({
        kind: 'partial',
        attempt: 1,
        entries: [
          { entry: 'appearance.theme', status: 'completed' },
          {
            entry: 'privacy.linkPreviews',
            status: 'failed',
            diagnostic: { code: 'config-reset-entry-failed' },
          },
          { entry: 'timeline.membership', status: 'completed' },
        ],
      });
      expect(JSON.stringify(outcome)).not.toContain('access_token');
      expect(config.resetLedger()).toMatchObject({ status: 'settled' });
    });

    it('contains a synchronous entry failure and continues resetting siblings', async () => {
      const failed = vi.fn(() => {
        throw new Error('access_token=do-not-export');
      });
      const sibling = vi.fn(() => undefined);
      const config = setupWith([
        entry('appearance.theme', { reset: failed }),
        entry('privacy.linkPreviews', { reset: sibling }),
      ]);

      const outcome = await firstValueFrom(config.resetToDefaults());

      expect(outcome).toEqual({
        kind: 'partial',
        attempt: 1,
        entries: [
          {
            entry: 'appearance.theme',
            status: 'failed',
            diagnostic: { code: 'config-reset-entry-failed' },
          },
          { entry: 'privacy.linkPreviews', status: 'completed' },
        ],
      });
      expect(JSON.stringify(outcome)).not.toContain('access_token');
      expect(sibling).toHaveBeenCalledOnce();
    });

    it('retries only entries still outstanding from the exact attempt', async () => {
      const completed = vi.fn(() => undefined);
      const retried = vi
        .fn()
        .mockImplementationOnce(() =>
          throwError(() => new Error('storage unavailable')),
        )
        .mockImplementationOnce(() => of({ kind: 'completed' as const }));
      const config = setupWith([
        entry('appearance.theme', { reset: completed }),
        entry('privacy.linkPreviews', { reset: retried }),
      ]);
      const first = await firstValueFrom(config.resetToDefaults());
      if (first.kind !== 'partial') throw new Error('Expected partial reset.');

      const second = await firstValueFrom(
        config.retryResetToDefaults(first.attempt),
      );

      expect(second).toEqual({
        kind: 'completed',
        attempt: 2,
        entries: [
          { entry: 'appearance.theme', status: 'completed' },
          { entry: 'privacy.linkPreviews', status: 'completed' },
        ],
      });
      expect(completed).toHaveBeenCalledOnce();
      expect(retried).toHaveBeenCalledTimes(2);
      await expect(
        firstValueFrom(config.retryResetToDefaults(first.attempt)),
      ).resolves.toEqual({ kind: 'unavailable', reason: 'stale-attempt' });
    });

    it('bounds observation while retaining and joining an uncertain Promise setter', async () => {
      vi.useFakeTimers();
      let settle!: () => void;
      const pending = new Promise<void>((resolve) => (settle = resolve));
      const reset = vi.fn(() => pending);
      const config = setupWith([entry('appearance.theme', { reset })]);
      const first = firstValueFrom(config.resetToDefaults());

      await vi.advanceTimersByTimeAsync(CONFIG_RESET_OBSERVATION_BUDGET_MS);
      await expect(first).resolves.toEqual({
        kind: 'partial',
        attempt: 1,
        entries: [{ entry: 'appearance.theme', status: 'in-progress' }],
      });

      const joined = firstValueFrom(config.resetToDefaults());
      expect(reset).toHaveBeenCalledOnce();
      settle();
      await vi.runAllTimersAsync();

      await expect(joined).resolves.toEqual({
        kind: 'completed',
        attempt: 1,
        entries: [{ entry: 'appearance.theme', status: 'completed' }],
      });
      expect(reset).toHaveBeenCalledOnce();
    });

    it('keeps an already-started reset owned after its observer cancels', async () => {
      let settle!: () => void;
      const pending = new Promise<void>((resolve) => (settle = resolve));
      const reset = vi.fn(() => pending);
      const config = setupWith([entry('appearance.theme', { reset })]);

      const observer = config.resetToDefaults().subscribe();
      observer.unsubscribe();
      settle();
      await flush();

      expect(config.resetLedger()).toEqual({
        attempt: 1,
        status: 'settled',
        entries: [{ entry: 'appearance.theme', status: 'completed' }],
      });
      expect(reset).toHaveBeenCalledOnce();
    });
  });
});
