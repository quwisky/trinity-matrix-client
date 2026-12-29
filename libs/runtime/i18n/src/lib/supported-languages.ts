import { InjectionToken } from '@angular/core';

export interface SupportedLanguage {
  readonly tag: string;
  readonly endonym: string;
}

export const SUPPORTED_LANGUAGES = new InjectionToken<
  readonly SupportedLanguage[]
>('SUPPORTED_LANGUAGES');

export const SOURCE_LANGUAGE = 'en';

/** Translation scopes, one `assets/i18n/<scope>/` folder each; `common` is the root scope. */
export const I18N_SCOPES = [
  'common',
  'settings',
  'auth',
  'rooms',
  'timeline',
  'composer',
  'roomSettings',
  'crypto',
  'serverAdmin',
] as const;

export type I18nScope = (typeof I18N_SCOPES)[number];
