import {
  RoomLinkService,
  type RoomLinkAction,
  type RoomLinkPreview,
} from '@trinity/data-access/discovery';
import { injectRoomsTranslate } from '../shared/rooms-translator';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  OnInit,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  AvatarComponent,
  EmptyStateComponent,
} from '@trinity/components/generic-content';
import { TrnButton } from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import {
  TrnDialogActions,
  TrnDialogDismiss,
  TrnDialogRef,
  TrnDialogShellComponent,
  TrnInsetGroup,
} from '@trinity/components/overlay';
import { TrnSpinnerComponent } from '@trinity/components/generic-content';
import { InvitesService } from '@trinity/data-access/room-library';
import { describeRoomLinkPreviewFailure } from '@trinity/data-access/discovery';
import {
  matrixRequestFailureText,
  reportMatrixRequestFailure,
  type MatrixLinkTarget,
} from '@trinity/util/matrix';
import { finalize, map, type Observable } from 'rxjs';

export interface RoomLinkPreviewResult {
  readonly accountId: string;
  readonly roomId: string;
  readonly isSpace: boolean;
  /** True only after this surface completed Join/Accept; synced sidebars may still lag. */
  readonly membershipChanged: boolean;
}

/** Accessible room information and explicit membership-action surface. */
@Component({
  selector: 'trn-room-link-preview',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('timeline')],
  imports: [
    TranslocoDirective,
    AvatarComponent,
    EmptyStateComponent,
    TrnButton,
    TrnIconComponent,
    TrnSpinnerComponent,
    TrnDialogActions,
    TrnDialogDismiss,
    TrnDialogShellComponent,
    TrnInsetGroup,
    NgTemplateOutlet,
  ],
  templateUrl: './room-link-preview.component.html',
  styleUrl: './room-link-preview.component.scss',
})
export class RoomLinkPreviewComponent implements OnInit {
  readonly target =
    input.required<Extract<MatrixLinkTarget, { kind: 'room' }>>();

  /** The account to preview as; omitted for a pasted link, which uses the active account. */
  readonly accountId = input<string>();

  private readonly dialogRef =
    inject<TrnDialogRef<RoomLinkPreviewResult | null>>(TrnDialogRef);
  private readonly roomLinks = inject(RoomLinkService);
  private readonly invites = inject(InvitesService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /** Cards are the sheet look; a desktop dialog keeps its plain tiles. */
  protected readonly sheet = this.dialogRef.presentation === 'sheet';

  private readonly translate = injectRoomsTranslate();
  readonly loading = signal(true);
  readonly preview = signal<RoomLinkPreview | null>(null);
  readonly loadFailure = signal<{
    readonly title: string;
    readonly message: string;
    readonly retryable: boolean;
  } | null>(null);
  readonly acting = signal(false);
  readonly actionError = signal<string | null>(null);
  /** A key under `timeline.roomLink`. */
  readonly success = signal<string | null>(null);
  private readonly membershipChanged = signal(false);

  readonly displayAddress = computed(() => {
    const preview = this.preview();
    return preview?.canonicalAddress ?? preview?.requestedAddress ?? null;
  });

  readonly primaryAction = computed<RoomLinkAction>(
    () => this.preview()?.action ?? 'none',
  );

  /** Under `timeline.roomLink`. */
  readonly joinRuleKey = computed(() => {
    switch (this.preview()?.joinRule) {
      case 'public':
        return 'joinRule.public';
      case 'knock':
        return 'joinRule.knock';
      case 'knock_restricted':
        return this.preview()?.action === 'join'
          ? 'joinRule.restrictedJoin'
          : 'joinRule.knock';
      case 'restricted':
        return 'joinRule.restricted';
      case 'invite':
      case 'private':
        return 'joinRule.invite';
      default:
        return 'joinRule.unknown';
    }
  });

  /** A key under `timeline.roomLink`. */
  readonly unavailableMessage = computed(() => {
    const preview = this.preview();
    if (!preview || preview.action !== 'none' || this.success()) return null;
    if (preview.membership === 'knock') {
      return 'unavailable.pending';
    }
    if (preview.membership === 'ban') {
      return 'unavailable.banned';
    }
    if (preview.joinRule === 'restricted') {
      return 'unavailable.restricted';
    }
    if (preview.joinRule === 'invite' || preview.joinRule === 'private') {
      return 'unavailable.invite';
    }
    return 'unavailable.none';
  });

  ngOnInit(): void {
    this.load();
  }

  retry(): void {
    // Retry temporarily removes its own control. Move focus to the shell's stable Close
    // button first so keyboard and screen-reader users never fall back to <body>.
    this.host.nativeElement
      .querySelector<HTMLElement>('[data-testid="dialog-close"]')
      ?.focus();
    this.load();
  }

  runPrimaryAction(): void {
    const preview = this.preview();
    if (!preview || this.acting()) return;
    if (preview.action === 'open') {
      this.dialogRef.close({
        accountId: preview.accountId,
        roomId: preview.roomId,
        isSpace: preview.isSpace,
        membershipChanged: this.membershipChanged(),
      });
      return;
    }

    const request = this.actionRequest(preview);
    if (!request) return;
    this.acting.set(true);
    this.actionError.set(null);
    this.success.set(null);
    request
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        finalize(() => this.acting.set(false)),
      )
      .subscribe({
        next: (roomId) => this.actionSucceeded(preview, roomId),
        error: (error: unknown) => this.actionFailed(preview.action, error),
      });
  }

  close(): void {
    this.dialogRef.close(null);
  }

  private load(): void {
    this.loading.set(true);
    this.preview.set(null);
    this.loadFailure.set(null);
    this.actionError.set(null);
    this.success.set(null);
    this.roomLinks
      .preview(this.target(), this.accountId())
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        finalize(() => this.loading.set(false)),
      )
      .subscribe({
        next: (preview) => this.preview.set(preview),
        error: (error: unknown) => {
          reportMatrixRequestFailure('preview linked room', error);
          const failure = describeRoomLinkPreviewFailure(error);
          this.loadFailure.set({
            title: this.translate(failure.titleKey),
            message: failure.messageKey
              ? this.translate(failure.messageKey)
              : matrixRequestFailureText(
                  error,
                  this.translate,
                  this.translate('timeline.roomLink.error.preview'),
                ),
            retryable: failure.retryable,
          });
        },
      });
  }

  private actionRequest(
    preview: RoomLinkPreview,
  ): Observable<string | null> | null {
    if (preview.action === 'join') {
      return this.roomLinks.join(preview);
    }
    if (preview.action === 'accept') {
      return this.invites
        .acceptInvite(preview.roomId, preview.accountId)
        .pipe(map(() => preview.roomId));
    }
    if (preview.action === 'knock') {
      return this.roomLinks.knock(preview).pipe(map(() => null));
    }
    return null;
  }

  private actionSucceeded(
    preview: RoomLinkPreview,
    roomId: string | null,
  ): void {
    if (preview.action === 'knock') {
      this.preview.set({ ...preview, membership: 'knock', action: 'none' });
      this.success.set('success.knock');
      return;
    }
    this.preview.set({
      ...preview,
      roomId: roomId ?? preview.roomId,
      membership: 'join',
      action: 'open',
    });
    this.membershipChanged.set(true);
    this.success.set(
      preview.action === 'accept' ? 'success.accept' : 'success.join',
    );
  }

  private actionFailed(action: RoomLinkAction, error: unknown): void {
    const operation =
      action === 'accept'
        ? 'accept linked room invitation'
        : action === 'knock'
          ? 'request access to linked room'
          : 'join linked room';
    reportMatrixRequestFailure(operation, error);
    this.actionError.set(
      matrixRequestFailureText(
        error,
        this.translate,
        action === 'knock'
          ? this.translate('timeline.roomLink.error.knock')
          : this.translate('timeline.roomLink.error.join'),
      ),
    );
  }
}
