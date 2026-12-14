import { app } from 'electron';
import en from './i18n/en.json';

type MessageKey = keyof typeof en;

// A new language is its `i18n/<tag>.json` and one entry here.
const catalogues: Record<string, Partial<Record<MessageKey, string>>> = { en };

/**
 * Main-process text in the OS language, falling back to English. The renderer's language
 * choice lives in its own storage and does not reach this process. Messages take `{name}`
 * parameters only, no ICU plural or select.
 */
export function t(
  key: MessageKey,
  params: Record<string, string> = {},
): string {
  // Before `ready` the locale may still be unset; the startup error boxes are then English.
  const locale = app.getLocale();
  const catalogue = catalogues[locale] ?? catalogues[locale.split('-')[0]];
  return (catalogue?.[key] || en[key]).replace(
    /\{(\w+)\}/g,
    (placeholder, name: string) => params[name] ?? placeholder,
  );
}
