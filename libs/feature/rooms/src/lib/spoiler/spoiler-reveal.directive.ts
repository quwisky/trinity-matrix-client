import {
  Directive,
  ElementRef,
  afterRenderEffect,
  inject,
  input,
} from '@angular/core';
import { Subject, type Observable } from 'rxjs';
import { roomsTranslator } from '../shared/rooms-translator';

/** Marks a spoiler element the user has chosen to uncover (drives the CSS reveal). */
const REVEALED_CLASS = 'is-revealed';

/** Holds the concealed bar's visible text, which the stylesheet draws with `attr()`. */
const BAR_TEXT_ATTRIBUTE = 'data-spoiler-bar';

/**
 * Click- (and keyboard-) to-reveal for spoiler content in a rendered message body. The
 * sanitizer tags spoilers with the `mx-spoiler` class because Angular's `[innerHTML]`
 * sanitizer strips the original `data-mx-spoiler` attribute. The body has no Angular
 * bindings, so this directive listens on the container and reveals the nearest concealed
 * spoiler. The revealing activation is swallowed (preventDefault/stop) so a first click on a
 * link *inside* a spoiler only uncovers it rather than following the link.
 *
 * It also names each concealed spoiler for screen readers, so its button does not read out
 * the hidden text, and writes the text its bar shows: bind the body's HTML to
 * `trnSpoilerReveal` so a new body gets both too.
 */
@Directive({
  selector: '[trnSpoilerReveal]',
  host: {
    '(click)': 'onClick($event)',
    '(keydown.enter)': 'onKey($event)',
    '(keydown.space)': 'onKey($event)',
    '(focusout)': 'onFocusOut($event)',
  },
})
export class SpoilerRevealDirective {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly translate = roomsTranslator('composer');
  private readonly revealedSpoilers = new Subject<HTMLElement>();

  readonly source = input('', { alias: 'trnSpoilerReveal' });

  /**
   * Each spoiler as it is revealed. InlineMxcImagesDirective, composed on the same element,
   * starts fetching the images inside it only then.
   */
  readonly revealed: Observable<HTMLElement> =
    this.revealedSpoilers.asObservable();

  constructor() {
    afterRenderEffect({
      write: () => {
        this.source();
        const translate = this.translate();
        for (const spoiler of this.host.nativeElement.querySelectorAll(
          `.mx-spoiler:not(.${REVEALED_CLASS})`,
        )) {
          // The sanitizer's own attribute: a sender can set neither it nor `aria-label`.
          const reason = spoiler.getAttribute('label');
          spoiler.setAttribute(
            'aria-label',
            reason
              ? translate('composer.spoiler.revealReason', { reason })
              : translate('composer.spoiler.reveal'),
          );
          spoiler.setAttribute(
            BAR_TEXT_ATTRIBUTE,
            reason
              ? translate('composer.spoiler.barReason', { reason })
              : translate('composer.spoiler.bar'),
          );
        }
      },
    });
  }

  // Angular types host-binding `$event` as the base `Event`, so accept that and read
  // the fields (`target`, `preventDefault`, `stopPropagation`) common to both.
  onClick(event: Event): void {
    const spoiler = (event.target as HTMLElement | null)?.closest<HTMLElement>(
      '.mx-spoiler',
    );
    this.reveal(spoiler, event);
  }

  onKey(event: Event): void {
    // Only when the spoiler itself is focused (tabindex is set on it in the sanitizer).
    const target = event.target as HTMLElement | null;
    this.reveal(target?.closest<HTMLElement>('.mx-spoiler'), event);
  }

  onFocusOut(event: Event): void {
    // A spoiler revealed while focused kept its tab stop (see reveal); drop it once focus leaves.
    const target = event.target as HTMLElement | null;
    if (target?.matches(`.mx-spoiler.${REVEALED_CLASS}`)) {
      target.removeAttribute('tabindex');
    }
  }

  private reveal(spoiler: HTMLElement | null | undefined, event: Event): void {
    if (!spoiler || spoiler.classList.contains(REVEALED_CLASS)) {
      return; // no spoiler here, or it is already uncovered — let the event proceed
    }
    event.preventDefault();
    event.stopPropagation();
    spoiler.classList.add(REVEALED_CLASS);
    // Revealed content is ordinary text again: no button and no name hiding it.
    spoiler.removeAttribute('aria-label');
    spoiler.removeAttribute(BAR_TEXT_ATTRIBUTE);
    spoiler.removeAttribute('role');
    this.revealedSpoilers.next(spoiler);
    // Removing the tab stop of the focused element would drop focus to <body>, so a
    // keyboard reveal keeps it until focus leaves (onFocusOut).
    if (spoiler.ownerDocument.activeElement !== spoiler) {
      spoiler.removeAttribute('tabindex');
    }
  }
}
