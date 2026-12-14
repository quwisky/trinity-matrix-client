import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TranslocoService } from '@jsverse/transloco';
import { sanitizeMatrixHtml } from '@trinity/util/matrix';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SpoilerRevealDirective } from './spoiler-reveal.directive';

@Component({
  imports: [SpoilerRevealDirective],
  template: `<div [innerHTML]="html()" [trnSpoilerReveal]="html()"></div>`,
})
class HostComponent {
  readonly html = signal('');
}

/** The rendered body of sender HTML, after the sanitizer and Angular's own. */
function render(formatted: string) {
  const fixture = TestBed.createComponent(HostComponent);
  fixture.componentInstance.html.set(sanitizeMatrixHtml(formatted));
  fixture.detectChanges();
  return { fixture, host: fixture.nativeElement as HTMLElement };
}

/** A container whose HTML holds a spoiler span (as the sanitizer would emit it). */
function container(html: string): HTMLElement {
  const el = document.createElement('div');
  el.innerHTML = html;
  return el;
}

/** A minimal event whose target is `el`, recording preventDefault/stopPropagation. */
function eventOn(el: Element) {
  return {
    target: el,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  } as unknown as Event;
}

describe('SpoilerRevealDirective', () => {
  let directive: SpoilerRevealDirective;

  beforeEach(() => {
    directive = TestBed.createComponent(
      HostComponent,
    ).debugElement.children[0].injector.get(SpoilerRevealDirective);
  });

  it('reveals a spoiler on click and swallows that activating event', () => {
    const root = container('<span class="mx-spoiler">secret</span>');
    const spoiler = root.querySelector('.mx-spoiler')!;
    const event = eventOn(spoiler);

    directive.onClick(event);

    expect(spoiler.classList.contains('is-revealed')).toBe(true);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(event.stopPropagation).toHaveBeenCalled();
  });

  it('reveals when a child of the spoiler is clicked (e.g. a link inside)', () => {
    const root = container(
      '<span class="mx-spoiler"><a href="https://x">link</a></span>',
    );
    const link = root.querySelector('a')!;
    const spoiler = root.querySelector('.mx-spoiler')!;

    directive.onClick(eventOn(link));

    expect(spoiler.classList.contains('is-revealed')).toBe(true);
  });

  it('lets a click on an already-revealed spoiler proceed (link works)', () => {
    const root = container('<span class="mx-spoiler is-revealed">x</span>');
    const spoiler = root.querySelector('.mx-spoiler')!;
    const event = eventOn(spoiler);

    directive.onClick(event);

    expect(event.preventDefault).not.toHaveBeenCalled();
  });

  it('ignores a click outside any spoiler', () => {
    const root = container('<span>plain</span>');
    const span = root.querySelector('span')!;
    const event = eventOn(span);

    directive.onClick(event);

    expect(event.preventDefault).not.toHaveBeenCalled();
  });

  it('reveals on a keyboard activation of the focused spoiler', () => {
    const root = container('<span class="mx-spoiler">secret</span>');
    const spoiler = root.querySelector('.mx-spoiler')!;
    const event = eventOn(spoiler);

    directive.onKey(event);

    expect(spoiler.classList.contains('is-revealed')).toBe(true);
    expect(event.preventDefault).toHaveBeenCalled();
  });

  it('stops naming a revealed spoiler as a button and drops its tab stop when unfocused', () => {
    const root = container(
      '<span class="mx-spoiler" role="button" tabindex="0" aria-label="Spoiler, activate to reveal">secret</span>',
    );
    const spoiler = root.querySelector('.mx-spoiler')!;

    directive.onClick(eventOn(spoiler));

    expect(spoiler.hasAttribute('aria-label')).toBe(false);
    expect(spoiler.hasAttribute('role')).toBe(false);
    // Ruling 2N2: revealed content is no longer interactive, so it leaves the tab order at
    // once when a pointer reveals it without focusing it.
    expect(spoiler.hasAttribute('tabindex')).toBe(false);
  });

  it('keeps a keyboard-revealed spoiler focused until focus leaves it', () => {
    const root = container(
      '<span class="mx-spoiler" role="button" tabindex="0" aria-label="Spoiler, activate to reveal">secret</span>',
    );
    document.body.append(root);
    const spoiler = root.querySelector<HTMLElement>('.mx-spoiler')!;
    spoiler.focus();

    directive.onKey(eventOn(spoiler));

    expect(document.activeElement).toBe(spoiler);
    expect(spoiler.getAttribute('tabindex')).toBe('0');
    expect(spoiler.hasAttribute('role')).toBe(false);
    expect(spoiler.hasAttribute('aria-label')).toBe(false);

    spoiler.blur();
    directive.onFocusOut(eventOn(spoiler));

    expect(spoiler.hasAttribute('tabindex')).toBe(false);
    root.remove();
  });

  it('names a concealed spoiler without a reason', () => {
    const { host } = render('<span data-mx-spoiler>secret</span>');

    expect(host.querySelector('.mx-spoiler')?.getAttribute('aria-label')).toBe(
      'Spoiler, activate to reveal',
    );
  });

  it('names a concealed spoiler with its reason', () => {
    const { host } = render(
      '<span data-mx-spoiler="ending of the film">she lives</span>',
    );

    expect(host.querySelector('.mx-spoiler')?.getAttribute('aria-label')).toBe(
      'Spoiler: ending of the film, activate to reveal',
    );
  });

  it('writes the text the concealed bar shows, and removes it on reveal', () => {
    const { host } = render(
      '<span data-mx-spoiler>secret</span>' +
        '<span data-mx-spoiler="ending of the film">she lives</span>',
    );
    const [plain, reasoned] = host.querySelectorAll('.mx-spoiler');

    expect(plain.getAttribute('data-spoiler-bar')).toBe('Spoiler');
    expect(reasoned.getAttribute('data-spoiler-bar')).toBe(
      'Spoiler: ending of the film',
    );

    plain.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    expect(plain.hasAttribute('data-spoiler-bar')).toBe(false);
  });

  it('rewrites the name and the bar text when the language changes', async () => {
    const { fixture, host } = render('<span data-mx-spoiler>secret</span>');
    const spoiler = host.querySelector('.mx-spoiler')!;
    const transloco = TestBed.inject(TranslocoService);
    transloco.setAvailableLangs(['en', 'de']);
    transloco.setTranslation(transloco.getTranslation('en'), 'de');
    transloco.setTranslation(
      {
        spoiler: { reveal: 'Spoiler, zum Anzeigen aktivieren', bar: 'Geheim' },
      },
      'composer/de',
    );

    transloco.setActiveLang('de');
    await fixture.whenStable();
    fixture.detectChanges();

    expect(spoiler.getAttribute('aria-label')).toBe(
      'Spoiler, zum Anzeigen aktivieren',
    );
    expect(spoiler.getAttribute('data-spoiler-bar')).toBe('Geheim');
  });

  it('gives bar text a sender wrote to nothing', () => {
    const { host } = render(
      '<span data-spoiler-bar="forged" class="mx-spoiler">a</span>' +
        '<span data-mx-spoiler data-spoiler-bar="forged">b</span>',
    );

    expect(host.innerHTML).not.toContain('forged');
    expect(host.querySelectorAll('[data-spoiler-bar]')).toHaveLength(1);
  });

  it('keeps a reason that looks like a message parameter as text', () => {
    const { host } = render(
      `<span data-mx-spoiler="{reason} {x, plural, other {#}} <b>">x</span>`,
    );

    expect(host.querySelector('.mx-spoiler')?.getAttribute('aria-label')).toBe(
      'Spoiler: {reason} {x, plural, other {#}} <b>, activate to reveal',
    );
    expect(host.querySelector('b')).toBeNull();
  });

  it('names the spoilers of a body that replaces the first', () => {
    const { fixture, host } = render('<span data-mx-spoiler>one</span>');

    fixture.componentInstance.html.set(
      sanitizeMatrixHtml('<span data-mx-spoiler="two">2</span>'),
    );
    fixture.detectChanges();

    expect(host.querySelector('.mx-spoiler')?.getAttribute('aria-label')).toBe(
      'Spoiler: two, activate to reveal',
    );
  });

  it('gives a name a sender wrote to nothing, and names a real spoiler itself', () => {
    const { host } = render(
      '<span aria-label="forged" class="mx-spoiler" label="forged">a</span>' +
        '<span data-mx-spoiler aria-label="forged" label="forged">b</span>',
    );

    expect(host.innerHTML).not.toContain('forged');
    expect(host.querySelectorAll('[aria-label]')).toHaveLength(1);
    expect(host.querySelector('.mx-spoiler')?.textContent).toBe('b');
  });

  it('keeps the tab stop of a concealed spoiler that loses focus', () => {
    const root = container(
      '<span class="mx-spoiler" tabindex="0">secret</span>',
    );
    const spoiler = root.querySelector('.mx-spoiler')!;

    directive.onFocusOut(eventOn(spoiler));

    expect(spoiler.getAttribute('tabindex')).toBe('0');
  });
});
