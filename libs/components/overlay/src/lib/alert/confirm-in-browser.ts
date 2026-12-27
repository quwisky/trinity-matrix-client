import {
  Observable,
  defaultIfEmpty,
  defer,
  of,
  switchMap,
  takeUntil,
} from 'rxjs';
import type { TrnAlertService } from './trn-alert.service';

export interface BrowserConfirmationText {
  readonly header: string;
  /** Asks the person to confirm in the browser, before the page opens. */
  readonly body: string;
  readonly openPage: string;
  readonly openFailed: string;
  /** Shown while the person is in the browser. */
  readonly done: string;
  /** Shown instead when they said they were done and the server saw no confirmation. */
  readonly pending: string;
  readonly confirmText: string;
  readonly cancelText: string;
}

/**
 * Has the person confirm something on a page in the browser: opens it, then waits for them to
 * say they are done there. They can open it again, as a closed tab or a blocked pop-up leaves
 * them without one and the browser does not tell. Emits false when they cancel or `closeWhen`
 * emits.
 */
export function confirmInBrowser$(
  alert: TrnAlertService,
  text: BrowserConfirmationText,
  page: {
    /** The page was opened before, and the server has no confirmation yet. */
    readonly pending: boolean;
    readonly open: () => Observable<boolean>;
    readonly closeWhen: Observable<unknown>;
  },
): Observable<boolean> {
  const shared = {
    header: text.header,
    cancelText: text.cancelText,
    closeWhen: page.closeWhen,
  };
  const offerPage = (message: string): Observable<boolean> =>
    alert
      .confirm$({ ...shared, message, confirmText: text.openPage })
      .pipe(switchMap((yes) => (yes ? openPage() : of(false))));
  const waitForDone = (message: string): Observable<boolean> =>
    alert
      .choose$({
        ...shared,
        message,
        confirmText: text.confirmText,
        alternativeText: text.openPage,
      })
      .pipe(
        switchMap((choice) =>
          choice === 'alternative' ? openPage() : of(choice === 'confirm'),
        ),
      );
  const openPage = (): Observable<boolean> =>
    page
      .open()
      .pipe(
        switchMap((opened) =>
          opened ? waitForDone(text.done) : offerPage(text.openFailed),
        ),
      );
  return defer(() =>
    page.pending ? waitForDone(text.pending) : offerPage(text.body),
  ).pipe(takeUntil(page.closeWhen), defaultIfEmpty(false));
}
