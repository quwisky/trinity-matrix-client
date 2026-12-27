import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
  type TestRequest,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { TRANSLOCO_CONFIG, TranslocoService } from '@jsverse/transloco';

import { provideTrinityI18n, resolveI18nScopes } from './i18n.providers';
import { SPOILER_LABEL } from './spoiler-label';

const languages = [
  { tag: 'en', endonym: 'English' },
  { tag: 'de', endonym: 'Deutsch' },
  { tag: 'pl', endonym: 'Polski' },
];

const english = {
  language: { systemDefault: 'System default' },
  probe: { items: '{count, plural, one {# item} other {# items}}' },
};

function activateGerman(
  german: object,
  source: object = english,
): TranslocoService {
  TestBed.configureTestingModule({
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      provideTrinityI18n({ languages }),
    ],
  });
  const transloco = TestBed.inject(TranslocoService);
  const http = TestBed.inject(HttpTestingController);
  transloco.load('de').subscribe();
  http.expectOne('assets/i18n/common/de.json').flush(german);
  http.expectOne('assets/i18n/common/en.json').flush(source);
  http.verify();
  transloco.setActiveLang('de');
  return transloco;
}

// Keys these tests define themselves. Variables keep the key extractor, which scans specs and
// cannot exclude them, from reading them as keys missing from English.
const items = 'probe.items';
const failed = 'probe.failed';
const quoted = 'probe.quoted';
const kind = 'probe.kind';

describe('provideTrinityI18n', () => {
  it('words a spoiler in the active language, and in English without translations', () => {
    expect(TestBed.inject(SPOILER_LABEL)('why')).toBe('Spoiler: why');
    TestBed.resetTestingModule();
    activateGerman({
      spoiler: { label: 'Verdeckt', labelReason: 'Verdeckt: {reason}' },
    });
    const label = TestBed.inject(SPOILER_LABEL);

    expect(label(null)).toBe('Verdeckt');
    expect(label('why')).toBe('Verdeckt: why');
  });

  it('formats plurals without evaluating code, as the CSP forbids it', () => {
    const transloco = activateGerman({
      probe: { items: '{count, plural, one {# Ding} other {# Dinge}}' },
    });
    const { Function: realFunction, eval: realEval } = globalThis;
    // A function expression, not an arrow, so `new Function(...)` reaches the throw.
    const forbidden = function (): never {
      throw new EvalError('unsafe-eval is not allowed');
    };
    globalThis.Function = forbidden as unknown as FunctionConstructor;
    globalThis.eval = forbidden;
    try {
      expect(transloco.translate(items, { count: 1 })).toBe('1 Ding');
      expect(transloco.translate(items, { count: 3 })).toBe('3 Dinge');
    } finally {
      globalThis.Function = realFunction;
      globalThis.eval = realEval;
    }
  });

  it('keeps apostrophes in a message without ICU syntax', () => {
    const transloco = activateGerman(
      {},
      { probe: { failed: "Couldn't load that language." } },
    );

    expect(transloco.translate(failed)).toBe("Couldn't load that language.");
  });

  it("keeps apostrophes beside an ICU argument and unescapes ''", () => {
    const transloco = activateGerman({
      probe: { quoted: "{name}'s room isn''t '{'open'}'" },
    });

    expect(transloco.translate(quoted, { name: 'Ana' })).toBe(
      "Ana's room isn't {open}",
    );
  });

  it('uses the plural rules of the active language for the same message', () => {
    const message = '{count, plural, one {one} few {few} other {other}}';
    const transloco = activateGerman({ probe: { kind: message } });
    transloco.setTranslation({ probe: { kind: message } }, 'pl');

    expect(transloco.translate(kind, { count: 3 })).toBe('other');
    transloco.setActiveLang('pl');
    expect(transloco.translate(kind, { count: 3 })).toBe('few');
    transloco.setActiveLang('de');
    expect(transloco.translate(kind, { count: 3 })).toBe('other');
  });

  it('falls back to English when the active language lacks a key', () => {
    const transloco = activateGerman({});

    expect(transloco.translate('language.systemDefault')).toBe(
      'System default',
    );
  });

  it('renders the English message when a translated ICU string is malformed', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const transloco = activateGerman({
      probe: { items: '{count, plural, one {# Ding' },
    });

    expect(transloco.translate(items, { count: 2 })).toBe('2 items');
    expect(transloco.translate(items, { count: 1 })).toBe('1 item');
    expect(warn).toHaveBeenCalledOnce();
  });

  describe('when a message renders in neither language', () => {
    const malformed = '{count, plural, one {# item';
    const onlyInGerman = 'probe.only';

    it('renders the key outside dev mode when the English message is malformed', () => {
      const transloco = activateGerman(
        { probe: { items: malformed } },
        { probe: { items: malformed } },
      );
      TestBed.inject(TRANSLOCO_CONFIG).prodMode = true;

      expect(transloco.translate(items, { count: 2 })).toBe(items);
    });

    it('renders the key outside dev mode when English lacks the key', () => {
      const transloco = activateGerman({ probe: { only: malformed } });
      TestBed.inject(TRANSLOCO_CONFIG).prodMode = true;

      expect(transloco.translate(onlyInGerman, { count: 2 })).toBe(
        onlyInGerman,
      );
    });

    it('throws in dev mode', () => {
      const transloco = activateGerman({ probe: { only: malformed } });

      expect(() => transloco.translate(onlyInGerman, { count: 2 })).toThrow();
    });
  });
});

describe('resolveI18nScopes', () => {
  afterEach(() => vi.useRealTimers());

  function resolve(): { http: HttpTestingController; resolved: () => boolean } {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideTrinityI18n({ languages }),
      ],
    });
    let resolved = false;
    TestBed.runInInjectionContext(
      resolveI18nScopes('rooms', 'timeline'),
    ).subscribe(() => (resolved = true));
    return {
      http: TestBed.inject(HttpTestingController),
      resolved: () => resolved,
    };
  }

  // Transloco asks for an English scope twice, as the language and as its own fallback.
  function answer(http: HttpTestingController, scope: string): void {
    http
      .match(`assets/i18n/${scope}/en.json`)
      .forEach((request) => request.flush({}));
  }

  it('resolves once every scope has loaded', () => {
    const { http, resolved } = resolve();

    answer(http, 'rooms');
    expect(resolved()).toBe(false);
    answer(http, 'timeline');

    expect(resolved()).toBe(true);
  });

  it('resolves when a scope cannot load, so the page still opens', () => {
    vi.useFakeTimers();
    const { http, resolved } = resolve();

    answer(http, 'rooms');
    // Transloco retries a failed file before it gives up, and logs the failure.
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (let attempt = 0; attempt < 10 && !resolved(); attempt++) {
      http.match('assets/i18n/timeline/en.json').forEach((request) => {
        // Failing one of the pair cancels the other.
        if (!request.cancelled) request.error(new ProgressEvent('error'));
      });
      vi.advanceTimersByTime(2_000);
    }

    expect(resolved()).toBe(true);
  });
});

describe('a language that lacks part of a scope', () => {
  // Variables, as above: the key extractor would report these as missing from English.
  const title = 'crypto.title';
  const close = 'crypto.close';

  function loadGermanScope(answerGerman: (request: TestRequest) => void): {
    transloco: TranslocoService;
    loaded: boolean;
  } {
    const transloco = activateGerman({});
    const http = TestBed.inject(HttpTestingController);
    let loaded = false;
    transloco.load('crypto/de').subscribe(() => (loaded = true));
    answerGerman(http.expectOne('assets/i18n/crypto/de.json'));
    http
      .expectOne('assets/i18n/crypto/en.json')
      .flush({ title: 'Encryption', close: 'Close' });
    http.verify();
    return { transloco, loaded };
  }

  it('reads the scope in English when the language has no file for it', () => {
    const { transloco, loaded } = loadGermanScope((request) =>
      request.flush('', { status: 404, statusText: 'Not Found' }),
    );

    // The encryption dialogs refuse to open when this load ends without a value.
    expect(loaded).toBe(true);
    expect(transloco.translate(title)).toBe('Encryption');
  });

  it('reads a missing or empty message in English', () => {
    const { transloco } = loadGermanScope((request) =>
      request.flush({ title: '' }),
    );

    expect(transloco.translate(title)).toBe('Encryption');
    expect(transloco.translate(close)).toBe('Close');
  });
});

describe('a scope that cannot load for a moment', () => {
  const title = 'crypto.title';
  const root = 'language.systemDefault';

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function setup() {
    const transloco = activateGerman({ language: { systemDefault: 'System' } });
    const http = TestBed.inject(HttpTestingController);
    const requests = (path: string) => http.match(`assets/i18n/${path}.json`);
    const drop = (path: string): number => {
      const waiting = requests(path).filter((request) => !request.cancelled);
      waiting.forEach((request) => request.error(new ProgressEvent('error')));
      return waiting.length;
    };
    return { transloco, requests, drop };
  }

  it('asks again after a pause and keeps the language', () => {
    const { transloco, requests, drop } = setup();
    let loaded = false;
    transloco.load('crypto/de').subscribe(() => (loaded = true));
    drop('crypto/de');
    drop('crypto/en');
    expect(requests('crypto/en')).toHaveLength(0);

    vi.advanceTimersByTime(1_000);
    requests('crypto/de').forEach((r) => r.flush({ title: 'Schlüssel' }));
    requests('crypto/en').forEach((r) => r.flush({ title: 'Encryption' }));

    expect(loaded).toBe(true);
    expect(transloco.translate(title)).toBe('Schlüssel');
  });

  it('reads in English after one more try when only the language file fails', () => {
    const { transloco, requests, drop } = setup();
    let loaded = false;
    transloco.load('crypto/de').subscribe(() => (loaded = true));
    requests('crypto/en').forEach((r) => r.flush({ title: 'Encryption' }));
    expect(drop('crypto/de')).toBe(1);
    expect(loaded).toBe(false);

    vi.advanceTimersByTime(1_000);
    expect(drop('crypto/de')).toBe(1);

    expect(loaded).toBe(true);
    expect(transloco.translate(title)).toBe('Encryption');
    expect(transloco.getActiveLang()).toBe('de');
  });

  it('gives up after three tries without changing the language, and loads on the next visit', () => {
    const { transloco, requests, drop } = setup();
    const languages: string[] = [];
    transloco.langChanges$.subscribe((language) => languages.push(language));
    // Two open views, each with a scope that fails, must not set each other off.
    transloco.selectTranslation('crypto').subscribe();
    transloco.selectTranslation('rooms').subscribe();

    let asked = 0;
    for (let second = 0; second < 60; second++) {
      asked += drop('crypto/en') + drop('rooms/en');
      requests('crypto/de').forEach((r) => !r.cancelled && r.flush({}));
      requests('rooms/de').forEach((r) => !r.cancelled && r.flush({}));
      vi.advanceTimersByTime(1_000);
    }

    expect(asked).toBe(6);
    expect(transloco.getActiveLang()).toBe('de');
    expect(languages).toEqual(['de']);
    expect(transloco.translate(root)).toBe('System');

    transloco.selectTranslation('crypto').subscribe();
    requests('crypto/de').forEach((r) => r.flush({ title: 'Schlüssel' }));
    requests('crypto/en').forEach((r) => r.flush({}));
    expect(transloco.translate(title)).toBe('Schlüssel');
  });

  it('does not wait for a language file the server does not have', () => {
    const { transloco, requests } = setup();
    let loaded = false;
    transloco.load('crypto/de').subscribe(() => (loaded = true));
    requests('crypto/en').forEach((r) => r.flush({ title: 'Encryption' }));
    requests('crypto/de').forEach((r) =>
      r.flush('', { status: 404, statusText: 'Not Found' }),
    );
    expect(loaded).toBe(true);
  });
});
