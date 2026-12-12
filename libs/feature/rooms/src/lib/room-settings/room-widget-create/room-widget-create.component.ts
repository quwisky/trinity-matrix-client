import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import {
  FormField,
  disabled,
  form,
  submit,
  validate,
} from '@angular/forms/signals';
import { TrnButton } from '@trinity/components/controls';
import { TrnFieldLockComponent } from '@trinity/components/generic-content';
import { TrnInput } from '@trinity/components/controls';
import { TrnLabel } from '@trinity/components/controls';
import { TrnToastService } from '@trinity/components/overlay';
import {
  WidgetManagementError,
  WidgetManagementService,
  type RoomWidgetTarget,
  type WidgetDraftFailure,
  validateRoomWidgetDraft,
} from '@trinity/data-access/widgets';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { firstValueFrom } from 'rxjs';
import { isImeKeydown } from '@trinity/util/ui';
import {
  injectRoomsTranslate,
  type RoomsTranslate,
} from '../../shared/rooms-translator';

interface WidgetDraftModel {
  name: string;
  rawUrl: string;
}

const EMPTY_DRAFT: WidgetDraftModel = { name: '', rawUrl: '' };

@Component({
  selector: 'trn-room-widget-create',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('roomSettings')],
  imports: [
    TranslocoDirective,
    TrnFieldLockComponent,
    FormField,
    TrnButton,
    TrnInput,
    TrnLabel,
  ],
  templateUrl: './room-widget-create.component.html',
  styleUrl: './room-widget-create.component.scss',
})
export class RoomWidgetCreateComponent {
  private readonly management = inject(WidgetManagementService);
  private readonly toast = inject(TrnToastService);
  private readonly translate = injectRoomsTranslate();
  /** Why the fields are locked for someone who cannot manage widgets here. */
  private readonly notEditable = this.translate(
    'roomSettings.widgets.notEditable',
  );
  private readonly model = signal<WidgetDraftModel>({ ...EMPTY_DRAFT });
  private readonly nameInput =
    viewChild<ElementRef<HTMLInputElement>>('nameInput');
  private readonly urlInput =
    viewChild<ElementRef<HTMLInputElement>>('urlInput');

  /** An example, the same in every language. */
  protected readonly urlExample =
    'https://widgets.example/room/$matrix_room_id';

  readonly target = input.required<RoomWidgetTarget>();
  readonly editable = input(true);
  readonly requestError = signal<string | null>(null);
  readonly dirty = computed(() => {
    const value = this.model();
    return value.name !== '' || value.rawUrl !== '';
  });

  readonly form = form(this.model, (path) => {
    disabled(path.name, { when: () => !this.editable() && this.notEditable });
    disabled(path.rawUrl, {
      when: () => !this.editable() && this.notEditable,
    });
    validate(path.name, ({ value }) =>
      validationError(
        validateRoomWidgetDraft({
          name: value(),
          rawUrl: 'https://widgets.example',
        }).failure,
        'name',
        this.translate,
      ),
    );
    validate(path.rawUrl, ({ value }) =>
      validationError(
        validateRoomWidgetDraft({ name: 'Widget', rawUrl: value() }).failure,
        'rawUrl',
        this.translate,
      ),
    );
  });

  /** Submit through Signal Forms so validation and duplicate suppression share one path. */
  async add(): Promise<void> {
    if (!this.editable()) return;
    this.requestError.set(null);
    await submit(this.form, {
      action: async (field) => {
        try {
          await firstValueFrom(
            this.management.create(this.target(), field().value()),
          );
          this.form().reset({ ...EMPTY_DRAFT });
          this.toast.show(this.translate('roomSettings.widgets.added'), {
            duration: 3000,
            variant: 'success',
          });
          this.focusName();
          return undefined;
        } catch (error) {
          this.requestError.set(managementFailureText(error, this.translate));
          return undefined;
        }
      },
      onInvalid: () => this.focusFirstInvalid(),
    });
  }

  /** Treat Enter like the Add button, except while an IME is composing text. */
  onEnter(event: Event): void {
    if (isImeKeydown(event)) {
      return;
    }
    event.preventDefault();
    void this.add();
  }

  focusName(): void {
    queueMicrotask(() => this.nameInput()?.nativeElement.focus());
  }

  discard(): void {
    this.requestError.set(null);
    this.form().reset({ ...EMPTY_DRAFT });
  }

  nameError(): string | null {
    return this.form.name().touched()
      ? (this.form.name().errors()[0]?.message ?? null)
      : null;
  }

  urlError(): string | null {
    return this.form.rawUrl().touched()
      ? (this.form.rawUrl().errors()[0]?.message ?? null)
      : null;
  }

  serverError(): string | null {
    return this.requestError();
  }

  private focusFirstInvalid(): void {
    const target = this.form.name().invalid()
      ? this.nameInput()
      : this.urlInput();
    target?.nativeElement.focus();
  }
}

function validationError(
  failure: WidgetDraftFailure | null,
  field: keyof WidgetDraftModel,
  tr: RoomsTranslate,
): { kind: WidgetDraftFailure; message: string } | undefined {
  if (!failure) {
    return undefined;
  }
  const belongsToName = failure.startsWith('name-');
  if ((field === 'name') !== belongsToName) {
    return undefined;
  }
  return { kind: failure, message: tr(DRAFT_FAILURE_KEYS[failure]) };
}

const DRAFT_FAILURE_KEYS: Record<WidgetDraftFailure, string> = {
  'name-required': 'roomSettings.widgets.nameRequired',
  'name-too-long': 'roomSettings.widgets.nameTooLong',
  'url-required': 'roomSettings.widgets.urlRequired',
  'url-too-long': 'roomSettings.widgets.urlTooLong',
  'invalid-url': 'roomSettings.widgets.invalidUrl',
  'https-required': 'roomSettings.widgets.httpsRequired',
  credentials: 'roomSettings.widgets.credentials',
  'dynamic-origin': 'roomSettings.widgets.dynamicOrigin',
};

function managementFailureText(error: unknown, tr: RoomsTranslate): string {
  if (error instanceof WidgetManagementError) {
    switch (error.code) {
      case 'forbidden':
        return tr('roomSettings.widgets.addForbidden');
      case 'uuid-unavailable':
      case 'uuid-collision':
        return tr('roomSettings.widgets.identifierFailed');
      case 'invalid-draft':
        return error.draftFailure
          ? tr(DRAFT_FAILURE_KEYS[error.draftFailure])
          : tr('roomSettings.widgets.checkDetails');
      default:
        break;
    }
  }
  return tr('roomSettings.widgets.addFailed');
}
