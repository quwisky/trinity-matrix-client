import { ApplicationRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideTranslocoScope } from '@jsverse/transloco';
import { fireEvent, screen } from '@testing-library/angular';
import { type SupportedLanguage } from '@trinity/runtime/i18n';
import {
  provideI18nTesting,
  provideLocaleStub,
} from '@trinity/runtime/i18n-testing';
import { type PreferenceCommandOutcome } from '@trinity/runtime/preferences';
import { render } from '@trinity/testing';
import { Subject, of, take } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LanguagePickerComponent } from './language-picker.component';

const TWO_LANGUAGES: readonly SupportedLanguage[] = [
  { tag: 'en', endonym: 'English' },
  { tag: 'de', endonym: 'Deutsch' },
];
const FAILURE: PreferenceCommandOutcome = {
  kind: 'unavailable',
  recovery: 'retry-storage',
  diagnostic: { code: 'preference-storage-unavailable' },
};
const LOAD_FAILED =
  "Couldn't load that language. Check your connection and try again.";

describe('LanguagePickerComponent', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  });

  async function setup(
    languages: readonly SupportedLanguage[] = TWO_LANGUAGES,
  ) {
    // The load finishes after the select has shown the pick, as a language file download does.
    const outcome = new Subject<PreferenceCommandOutcome>();
    const setChoice = vi.fn(() => outcome.pipe(take(1)));
    await render(LanguagePickerComponent, {
      providers: [
        // login.page provides the auth scope; the picker's keys must still resolve from common.
        provideTranslocoScope('auth'),
        provideI18nTesting(['common', 'auth']),
        provideLocaleStub({ languages, setChoice }),
      ],
    });
    return { setChoice, outcome };
  }

  const select = () => screen.getByRole('combobox', { name: 'Language' });
  const options = async () => {
    fireEvent.click(select());
    return (await screen.findAllByRole('option')).map((o) =>
      o.textContent?.trim(),
    );
  };
  async function choose(option: string): Promise<void> {
    fireEvent.click(select());
    fireEvent.click(await screen.findByRole('option', { name: option }));
    await TestBed.inject(ApplicationRef).whenStable();
  }

  it('lists system default and each language by its own name', async () => {
    await setup();
    expect(await options()).toEqual(['System default', 'English', 'Deutsch']);
  });

  it('calls setChoice with the selected tag', async () => {
    const { setChoice } = await setup();
    await choose('Deutsch');
    expect(setChoice).toHaveBeenCalledWith('de');
  });

  it('renders nothing with a single language', async () => {
    await setup([{ tag: 'en', endonym: 'English' }]);
    expect(screen.queryByTestId('login-language-select')).toBeNull();
  });

  it('reverts and reports when the language fails to load', async () => {
    const { outcome } = await setup();
    await choose('Deutsch');
    expect(select()).toHaveTextContent('Deutsch');
    outcome.next(FAILURE);
    expect(await screen.findByText(LOAD_FAILED)).toBeVisible();
    expect(select()).toHaveTextContent('System default');
  });

  it('reverts when the failure arrives before the pick has rendered', async () => {
    // A cached language file and a storage that refuses at once fail synchronously.
    const { setChoice } = await setup();
    setChoice.mockReturnValueOnce(of(FAILURE));
    await choose('Deutsch');
    expect(await screen.findByText(LOAD_FAILED)).toBeVisible();
    expect(select()).toHaveTextContent('System default');
    expect(setChoice).toHaveBeenCalledExactlyOnceWith('de');
  });
});
