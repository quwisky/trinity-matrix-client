import { DOCUMENT, NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import {
  TrnActionAvailability,
  TrnButton,
  TrnSwitchComponent,
} from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import {
  TrnInsetDividerComponent,
  TrnInsetGroup,
  TrnInsetRow,
  TrnSettingsGroupComponent,
  TrnSurfaceService,
} from '@trinity/components/overlay';
import { AppLockService } from '@trinity/data-access/app-lock';
import {
  HostCapabilitiesService,
  HostScreenPrivacyService,
} from '@trinity/runtime/host';
import {
  Observable,
  catchError,
  defaultIfEmpty,
  filter,
  map,
  of,
  take,
} from 'rxjs';
import { RowTextComponent } from '../../shared/row-text.component';
import { settingsTranslator } from '../../shared/settings-translator';
import {
  AppLockChoiceSheetComponent,
  type AppLockChoice,
} from './app-lock-choice-sheet.component';
import { AppLockFlows, STOPPED, type AppLockFlowEnd } from './app-lock-flows';
import {
  choiceLabel,
  failureMessage,
  lockAfterChoices,
  methodBranch,
  notificationTextChoices,
  pinUnreadableNote,
  switchDescription,
  type AppLockChange,
} from './app-lock-group.copy';

const SWITCH = '#app-lock-switch';
/** Where focus goes after a change whose own control is gone or lost it. */
const STAND_IN: Readonly<Record<AppLockChange, string>> = {
  enable: SWITCH,
  disable: SWITCH,
  'clear-pin': SWITCH,
  'lock-after': '[data-testid=app-lock-after]',
  'notification-text': '[data-testid=app-lock-notification-text]',
  'change-pin': '[data-testid=app-lock-change-pin]',
};

/** Which App lock group to show; `hidden` where the host has no App lock (the web). */
type AppLockView = 'controls' | 'pin-unreadable' | 'keyring' | 'hidden';

/**
 * Settings › Security › App lock: the switch, Lock after, Notification text and Change PIN,
 * or why App lock can't be used here. Every change after setup needs a fresh verification,
 * and a row always shows the stored value, so nothing is left half-changed.
 */
@Component({
  selector: 'trn-app-lock-group',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './app-lock-group.component.html',
  providers: [AppLockFlows, provideTranslocoScope('settings')],
  imports: [
    NgTemplateOutlet,
    RowTextComponent,
    TranslocoDirective,
    TrnActionAvailability,
    TrnButton,
    TrnIconComponent,
    TrnInsetDividerComponent,
    TrnInsetGroup,
    TrnInsetRow,
    TrnSettingsGroupComponent,
    TrnSwitchComponent,
  ],
})
export class AppLockGroupComponent {
  private readonly appLock = inject(AppLockService);
  private readonly flows = inject(AppLockFlows);
  private readonly surfaces = inject(TrnSurfaceService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly document = inject(DOCUMENT);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly translate = settingsTranslator();
  /** The host's negotiated operations; none until it answers or if it can't. */
  private readonly manifest = toSignal(
    inject(HostCapabilitiesService)
      .manifest()
      .pipe(catchError(() => of(null))),
    { initialValue: null },
  );
  /** What the host's app-switcher cover does; none until it answers or if it can't. */
  private readonly screenPrivacy = toSignal(
    inject(HostScreenPrivacyService)
      .support()
      .pipe(catchError(() => of(null))),
    { initialValue: null },
  );
  /** The web has no App lock. */
  private readonly hostHasAppLock = computed(
    () => this.manifest()?.operations['user-presence'].kind === 'supported',
  );
  private readonly lockAfterChoices = computed(() =>
    lockAfterChoices(this.translate()),
  );
  private readonly notificationTextChoices = computed(() =>
    notificationTextChoices(this.translate()),
  );

  protected readonly appName = this.appLock.appName;
  /** Clearing an unreadable PIN is allowed only over a readable "off". */
  protected readonly canClearPin = this.appLock.canClearUnreadablePin;
  protected readonly storedPinUnreadableNote = computed(() =>
    this.translate()(
      this.canClearPin()
        ? 'settings.security.appLock.storedPinUnreadableClear'
        : 'settings.security.appLock.storedPinUnreadable',
      { appName: this.appName },
    ),
  );
  /** What the app-switcher cover does, where the host has one. */
  protected readonly screenPrivacyNote = computed(() => {
    const cover = this.screenPrivacy();
    return this.manifest()?.operations['screen-privacy'].kind === 'supported' &&
      cover?.kind === 'supported'
      ? this.translate()(
          // A cover that also blocks capture says so: people would take it for a fault.
          cover.blocksCapture
            ? 'settings.security.appLock.screenPrivacyBlocksCapture'
            : 'settings.security.appLock.screenPrivacyCover',
          { appName: this.appName },
        )
      : null;
  });
  protected readonly lockAfterValue = computed(() =>
    choiceLabel(this.lockAfterChoices(), this.appLock.lockAfter()),
  );
  protected readonly notificationTextValue = computed(() =>
    choiceLabel(
      this.notificationTextChoices(),
      this.appLock.notificationText(),
    ),
  );
  protected readonly enabled = this.appLock.enabled;
  protected readonly pinState = this.appLock.pinState;
  protected readonly busy = signal(false);
  /** Why the last change didn't happen; announced. */
  protected readonly error = signal<string | null>(null);
  /** A quiet confirmation for a change the rows can't show (a new PIN). */
  protected readonly status = signal('');
  protected readonly view = computed((): AppLockView => {
    if (this.enabled() || this.appLock.offered()) return 'controls';
    const pin = this.pinState();
    if (pin === 'unreadable') return 'pin-unreadable';
    return pin === 'not-supported' && this.hostHasAppLock()
      ? 'keyring'
      : 'hidden';
  });
  /** The system prompt's `method` branch, or null where the PIN is the only way. */
  protected readonly method = computed(() => {
    const system = this.appLock.support().system;
    return system.kind === 'available' ? methodBranch(system.biometry) : null;
  });
  protected readonly switchDescription = computed(() =>
    switchDescription(
      this.translate(),
      this.enabled(),
      this.method(),
      this.appName,
    ),
  );
  /** With the lock on: the system prompt still confirms changes, else the reset. */
  protected readonly pinUnreadableNote = computed(() =>
    pinUnreadableNote(this.translate(), this.method(), this.appName),
  );
  /**
   * Whether Change PIN can work: a PIN to check, or the system prompt, which can also replace
   * a PIN record the host can't read. Without either, the notes say what's left.
   */
  protected readonly canChangePin = computed(() => {
    const pin = this.pinState();
    return (
      pin === 'ready' ||
      (this.appLock.systemAvailable() &&
        (pin === 'not-set' || pin === 'unreadable'))
    );
  });
  /** On, with no PIN and no system prompt: nothing here can confirm a change. */
  protected readonly noPinToCheck = computed(
    () => this.pinState() === 'not-set' && !this.appLock.systemAvailable(),
  );
  protected readonly noScreenLock = computed(() => {
    const system = this.appLock.support().system;
    return (
      system.kind === 'unavailable' && system.reason === 'no-device-credential'
    );
  });

  constructor() {
    this.refresh();
    // One verification covers changes only while Settings stays open.
    this.destroyRef.onDestroy(() => this.appLock.endGuardWindow());
  }

  protected toggle(on: boolean): void {
    if (on === this.enabled()) return;
    if (on) this.run('enable', this.flows.turnOn());
    else
      this.run(
        'disable',
        this.flows.guarded(() => this.appLock.disable()),
      );
  }

  protected chooseLockAfter(): void {
    this.askChoice({
      title: this.translate()('settings.security.appLock.lockAfter'),
      choices: this.lockAfterChoices(),
      current: this.appLock.lockAfter(),
    }).subscribe((value) =>
      this.run(
        'lock-after',
        this.flows.guarded(() => this.appLock.setLockAfter(value)),
      ),
    );
  }

  protected chooseNotificationText(): void {
    const phone = this.appLock.lockScreenTextOffered;
    this.askChoice({
      title: this.translate()(
        'settings.security.appLock.notificationText.label',
      ),
      choices: this.notificationTextChoices().filter(
        ({ value }) => phone || value !== 'hide-on-lock-screen',
      ),
      current: this.appLock.notificationText(),
      notificationNotes: phone,
    }).subscribe((value) =>
      this.run(
        'notification-text',
        this.flows.guarded(() => this.appLock.setNotificationText(value)),
      ),
    );
  }

  protected changePin(): void {
    if (!this.canChangePin()) return;
    this.run('change-pin', this.flows.changePin());
  }

  /** App lock is readably off over a PIN record that can't be read: clear it. */
  protected clearStoredPin(): void {
    this.run('clear-pin', this.flows.clearUnreadablePin());
  }

  /** Re-read whether the stored PIN can be read (a keyring unlocked meanwhile). */
  protected retryPin(): void {
    if (this.busy()) return;
    const trigger = this.document.activeElement;
    this.error.set(null);
    this.status.set('');
    this.busy.set(true);
    this.appLock
      .refreshSupport()
      .pipe(
        take(1),
        defaultIfEmpty(null),
        catchError(() => of(null)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe(() => {
        this.busy.set(false);
        this.restoreFocus(trigger, SWITCH);
        if (this.pinState() === 'unreadable') {
          this.status.set(
            this.translate()('settings.security.appLock.stillUnreadable', {
              appName: this.appName,
            }),
          );
        }
      });
  }

  /** Opens the choices in a sheet; emits only a choice that differs from the stored one. */
  private askChoice<T extends string>(sheet: {
    readonly title: string;
    readonly choices: readonly AppLockChoice<T>[];
    readonly current: T;
    readonly notificationNotes?: boolean;
  }): Observable<T> {
    return this.surfaces
      .open<string, AppLockChoiceSheetComponent>(AppLockChoiceSheetComponent, {
        inputs: sheet,
      })
      .closed.pipe(
        take(1),
        map(
          (pressed) =>
            sheet.choices.find(({ value }) => value === pressed)?.value,
        ),
        filter((value) => value !== undefined),
        // The lock can go off under an open sheet: the lock screen's Retry reads the setting again.
        filter((value) => this.enabled() && value !== sheet.current),
        takeUntilDestroyed(this.destroyRef),
      );
  }

  private run(change: AppLockChange, flow: Observable<AppLockFlowEnd>): void {
    if (this.busy()) return;
    // The switch is disabled while its dialogs are open, so they can't hand focus back to it.
    const trigger = this.document.activeElement;
    this.error.set(null);
    this.status.set('');
    this.busy.set(true);
    flow
      .pipe(
        take(1),
        defaultIfEmpty(STOPPED),
        catchError(() =>
          // Commands never error; anything else reads as "not changed".
          of<AppLockFlowEnd>({
            kind: 'failed',
            reason: 'setting-not-saved',
          }),
        ),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((end) => {
        this.busy.set(false);
        this.finish(change, end);
        this.restoreFocus(trigger, STAND_IN[change]);
      });
  }

  /**
   * Once the controls are enabled again, focus goes back to the control that started the
   * change, or, if that one has gone (Clear the stored PIN gives way to the switch), to the
   * control that now stands for it. Focus that is still somewhere real is left alone.
   */
  private restoreFocus(trigger: Element | null, standIn: string): void {
    afterNextRender(
      () => {
        const active = this.document.activeElement;
        if (active && active !== this.document.body) return;
        const target =
          trigger instanceof HTMLElement && trigger.isConnected
            ? trigger
            : this.host.nativeElement.querySelector<HTMLElement>(standIn);
        target?.focus();
      },
      { injector: this.injector },
    );
  }

  private finish(change: AppLockChange, end: AppLockFlowEnd): void {
    switch (end.kind) {
      case 'completed':
        if (change === 'change-pin') {
          this.status.set(
            this.translate()('settings.security.appLock.pinChanged'),
          );
        }
        if (change === 'clear-pin') {
          // The switch's view replaces the note: say it once its live region is on screen.
          afterNextRender(
            () =>
              this.status.set(
                this.translate()('settings.security.appLock.storedPinCleared'),
              ),
            { injector: this.injector },
          );
        }
        return;
      case 'stopped':
        return;
      case 'refused':
        this.error.set(end.message);
        return;
      case 'failed':
        this.error.set(
          failureMessage(this.translate(), change, end.reason, this.appName),
        );
        // What the host can do may have changed (a store that broke): show what's true now.
        this.refresh();
        return;
      default: {
        const unhandled: never = end;
        void unhandled;
      }
    }
  }

  private refresh(): void {
    this.appLock
      .refreshSupport()
      .pipe(
        take(1),
        catchError(() => of(null)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe();
  }
}
