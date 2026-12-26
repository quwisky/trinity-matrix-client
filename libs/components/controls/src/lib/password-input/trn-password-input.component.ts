import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  booleanAttribute,
  computed,
  contentChild,
  effect,
  input,
  signal,
} from '@angular/core';
import { TrnIconComponent } from '@trinity/components/foundations';
import { commonTranslator } from '@trinity/runtime/i18n';
import { TrnButton } from '../button/trn-button';
import { TrnInput } from '../input/trn-input';

/**
 * Wraps a projected `<input trnInput>` and shows its show/hide-password toggle inside the
 * field's trailing edge. The page keeps the input and its bindings (`[formField]`, `id`,
 * `aria-describedby`); this component writes the input's native `type` property from a
 * content query, so the page must not bind `[type]`. Signal Forms never writes `type`, so the
 * two do not fight.
 * The button is `type="button"`, so Enter in the field still submits through the page.
 * While the field is disabled the toggle steps aside for the lock a `trn-field-lock` around
 * this component draws in the same place.
 */
@Component({
  selector: 'trn-password-input',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TrnButton, TrnIconComponent],
  host: {
    class: 'relative block [&>input]:pe-12',
  },
  template: `
    <ng-content />
    @if (!fieldDisabled()) {
      <button
        trnBtn
        presentation="ghost"
        shape="icon"
        size="sm"
        type="button"
        class="absolute end-0.5 top-1/2 -translate-y-1/2 pointer-coarse:size-10"
        [attr.aria-label]="
          t(
            visible() ? 'components.password.hide' : 'components.password.show',
            { label: label() ?? t('components.password.noun') }
          )
        "
        [attr.aria-pressed]="visible()"
        [disabled]="disabled()"
        (click)="visible.set(!visible())"
      >
        <trn-icon [name]="visible() ? 'eye-off' : 'eye'" motion="pop" />
      </button>
    }
  `,
})
export class TrnPasswordInputComponent {
  private readonly field = contentChild(TrnInput, { read: ElementRef });
  private readonly control = contentChild(TrnInput);
  protected readonly fieldDisabled = computed(
    () => this.control()?.disabled() ?? false,
  );

  readonly disabled = input(false, { transform: booleanAttribute });
  /** What the field holds, for the button's name: "Show PIN" rather than "Show password". */
  readonly label = input<string>();
  protected readonly t = commonTranslator();
  protected readonly visible = signal(false);

  constructor() {
    effect(() => {
      const element = this.field()?.nativeElement as
        HTMLInputElement | undefined;
      if (!element) return;
      element.type = this.visible() ? 'text' : 'password';
      // A browser's cloud spell check would send the shown password to its vendor.
      element.setAttribute('spellcheck', 'false');
    });
  }
}
