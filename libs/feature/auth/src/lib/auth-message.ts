import { computed, inject, type Signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { TranslocoService } from '@jsverse/transloco';

/** An `auth` key with its parameters, or text that is not ours to translate (the server's words). */
export type AuthMessage =
  | {
      readonly key: string;
      readonly params?: Readonly<Record<string, unknown>>;
    }
  | { readonly text: string };

/**
 * Translates messages inside a `computed`: the function changes once the `auth` scope has
 * loaded and on every language change, and returns '' for a key until the scope has loaded.
 * A bare string is a key without parameters. Call it in an injection context.
 */
export function authTranslator(): Signal<
  (message: AuthMessage | string) => string
> {
  const transloco = inject(TranslocoService);
  const catalog = toSignal(transloco.selectTranslation('auth'));
  return computed(() => {
    const loaded = catalog() !== undefined;
    return (message) => {
      if (typeof message === 'string') message = { key: message };
      if ('text' in message) return message.text;
      return loaded ? transloco.translate(message.key, message.params) : '';
    };
  });
}

/** `source` as text in the active language; see {@link authTranslator}. */
export function authMessageText(
  source: Signal<AuthMessage | null>,
): Signal<string | null> {
  const translator = authTranslator();
  return computed(() => {
    const message = source();
    return message ? translator()(message) : null;
  });
}
