import {
  DestroyRef,
  DOCUMENT,
  inject,
  makeEnvironmentProviders,
  provideEnvironmentInitializer,
  type EnvironmentProviders,
} from '@angular/core';
import { isImeKeydown } from '@trinity/util/ui';

/**
 * The keys an input method uses in its candidate window. Enter is left to each handler's own
 * `isImeKeydown` check: on Safari, ProseMirror waits for the Enter that ended a composition, and
 * would ignore the next one instead.
 */
const CANDIDATE_KEYS = /^(Escape|Tab|Arrow(Up|Down|Left|Right))$/;

/**
 * Keeps the keys that work an input method's candidate window (Japanese, Chinese, Korean) from
 * every key handler in the app, the overlay library's included. The input method still gets them.
 */
export function provideImeKeydownGuard(): EnvironmentProviders {
  return makeEnvironmentProviders([
    provideEnvironmentInitializer(() => {
      const view = inject(DOCUMENT).defaultView;
      const guard = (event: KeyboardEvent): void => {
        if (CANDIDATE_KEYS.test(event.key) && isImeKeydown(event)) {
          event.stopImmediatePropagation();
        }
      };
      // The window's capture phase runs before any other listener on the page.
      view?.addEventListener('keydown', guard, true);
      inject(DestroyRef).onDestroy(() =>
        view?.removeEventListener('keydown', guard, true),
      );
    }),
  ]);
}
