import { app } from 'electron';
import en from './i18n/en.json';
import hu from './i18n/hu.json';

type MessageKey = keyof typeof en;

// A new language is its `i18n/<tag>.json` and one entry here.
const catalogues: Record<string, Partial<Record<MessageKey, string>>> = {
  en,
  hu,
};

/**
 * Main-process text in the OS language, falling back to English. The renderer's language
 * choice lives in its own storage and does not reach this process. Messages take `{name}`
 * parameters only, no ICU plural or select.
 */
export function t(
  key: MessageKey,
  params: Record<string, string> = {},
): string {
  const locale = currentLocale();
  const catalogue = catalogues[locale] ?? catalogues[locale.split('-')[0]];
  return (catalogue?.[key] || en[key]).replace(
    /\{(\w+)\}/g,
    (placeholder, name: string) => params[name] ?? placeholder,
  );
}

// Before `ready` the locale may be unset or unreadable; the startup error boxes are then
// English, and reading it must never replace the error they report.
function currentLocale(): string {
  try {
    return app.getLocale();
  } catch {
    return '';
  }
}
